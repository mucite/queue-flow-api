/**
 * Batch Processor Utility
 * Reusable batch processing with MongoDB cursors, concurrency control, and error handling
 * Prevents memory issues by streaming documents instead of loading all at once
 */

import { Model, Document } from 'mongoose';

export interface BatchProcessorOptions<T> {
  batchSize?: number;
  concurrency?: number;
  onBatchStart?: (batchNumber: number, batchSize: number) => void;
  onBatchComplete?: (batchNumber: number, processed: number, errors: number) => void;
  onItemError?: (item: T, error: Error) => void;
  continueOnError?: boolean;
}

export interface BatchProcessorResult {
  total: number;
  successful: number;
  failed: number;
}

/**
 * Process documents in batches using MongoDB cursor streaming
 * @param model - Mongoose model to query
 * @param query - MongoDB filter query
 * @param processor - Async function to process each document
 * @param options - Batch processing options
 * @returns Processing results (total, successful, failed)
 */
export async function processBatch<T extends Document>(
  model: Model<T>,
  query: any,
  processor: (item: T) => Promise<void>,
  options: BatchProcessorOptions<T> = {}
): Promise<BatchProcessorResult> {
  const {
    batchSize = 500,
    concurrency = 10,
    onBatchStart,
    onBatchComplete,
    onItemError,
    continueOnError = true
  } = options;

  let batchNumber = 0;
  let totalProcessed = 0;
  let totalErrors = 0;
  let batch: T[] = [];

  const cursor = model.find(query).cursor();

  const processBatchItems = async (items: T[]): Promise<void> => {
    batchNumber++;
    if (onBatchStart) {
      onBatchStart(batchNumber, items.length);
    }

    let batchErrors = 0;

    // Process items in chunks based on concurrency limit
    for (let i = 0; i < items.length; i += concurrency) {
      const chunk = items.slice(i, i + concurrency);

      const results = await Promise.allSettled(chunk.map(item => processor(item)));

      results.forEach((result, index) => {
        if (result.status === 'rejected') {
          batchErrors++;
          totalErrors++;
          if (onItemError) {
            onItemError(chunk[index], result.reason);
          }
          if (!continueOnError) {
            throw result.reason;
          }
        }
      });
    }

    totalProcessed += items.length;
    if (onBatchComplete) {
      onBatchComplete(batchNumber, items.length, batchErrors);
    }
  };

  // Stream documents from MongoDB cursor
  for await (const doc of cursor) {
    batch.push(doc);
    if (batch.length >= batchSize) {
      await processBatchItems(batch);
      batch = [];
    }
  }

  // Process remaining items
  if (batch.length > 0) {
    await processBatchItems(batch);
  }

  return {
    total: totalProcessed,
    successful: totalProcessed - totalErrors,
    failed: totalErrors
  };
}
