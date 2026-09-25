import {NextFunction, Request, Response} from 'express';
import {z, ZodError} from 'zod';

/**
 * Middleware to validate request data using Zod schemas
 * Provides type-safe validation consistent with frontend
 */
export const validateZod = (schema: z.ZodSchema) => {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      req.body = await schema.parseAsync(req.body);

      next();
    } catch (error: unknown) {
      if (error instanceof ZodError) {
        return res.status(400).json({
          error: 'Validation failed',
          details: error.issues.map((err: z.ZodIssue) => ({
            field: err.path.join('.'),
            message: err.message,
          })),
        });
      }

      return res.status(500).json({
        error: 'Internal validation error',
      });
    }
  };
};
