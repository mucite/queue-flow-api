import axios from 'axios';
import { CHAPA_SECRET_KEY, CHAPA_CALLBACK_URL, CHAPA_RETURN_URL } from '../config/env.js';

const CHAPA_BASE_URL = 'https://api.chapa.co/v1';

// ─── Tunables (via env) ────────────────────────────────────────────────────
const MAX_CONCURRENCY   = parseInt(process.env.CHAPA_MAX_CONCURRENCY   || '15');  // max simultaneous outbound calls
const MAX_RETRIES       = parseInt(process.env.CHAPA_MAX_RETRIES       || '2');   // retries per call (total attempts = MAX_RETRIES + 1)
const RETRY_BASE_MS     = parseInt(process.env.CHAPA_RETRY_BASE_MS     || '500'); // 500ms → 1s → 2s
const CIRCUIT_THRESHOLD = parseInt(process.env.CHAPA_CIRCUIT_THRESHOLD || '5');   // open circuit after N consecutive failures
const CIRCUIT_RESET_MS  = parseInt(process.env.CHAPA_CIRCUIT_RESET_MS  || '30000'); // stay open for 30 s

// ─── Concurrency limiter (semaphore) ──────────────────────────────────────
let activeRequests = 0;
const waitQueue: Array<() => void> = [];

function acquireSlot(): Promise<void> {
    if (activeRequests < MAX_CONCURRENCY) {
        activeRequests++;
        return Promise.resolve();
    }
    return new Promise(resolve => waitQueue.push(resolve));
}

function releaseSlot(): void {
    if (waitQueue.length > 0) {
        waitQueue.shift()!();          // hand slot directly to next waiter
    } else {
        activeRequests--;
    }
}

// ─── Circuit breaker ──────────────────────────────────────────────────────
let consecutiveFailures = 0;
let circuitOpenUntil = 0;

function checkCircuit(label: string): void {
    if (consecutiveFailures >= CIRCUIT_THRESHOLD && Date.now() < circuitOpenUntil) {
        const secsLeft = Math.ceil((circuitOpenUntil - Date.now()) / 1000);
        throw new Error(`Payment gateway temporarily unavailable. Please try again in ${secsLeft}s.`);
    }
}

function recordSuccess(): void {
    if (consecutiveFailures > 0) {
        console.log('[Chapa] Circuit reset after successful call');
        consecutiveFailures = 0;
    }
}

function recordFailure(label: string): void {
    consecutiveFailures++;
    if (consecutiveFailures >= CIRCUIT_THRESHOLD) {
        circuitOpenUntil = Date.now() + CIRCUIT_RESET_MS;
        console.error(`[Chapa] Circuit OPEN after ${consecutiveFailures} consecutive failures — pausing for ${CIRCUIT_RESET_MS / 1000}s`);
    }
}

// ─── Retry helpers ────────────────────────────────────────────────────────
function isRetryable(error: any): boolean {
    const status = error.response?.status;
    return (
        status === 429 ||                    // Chapa rate-limited us
        status === 502 || status === 503 || status === 504 || // gateway errors
        error.code === 'ECONNABORTED' ||     // axios timeout
        error.code === 'ETIMEDOUT' ||
        error.code === 'ECONNRESET'
    );
}

async function withChapa<T>(label: string, fn: () => Promise<T>): Promise<T> {
    checkCircuit(label);
    await acquireSlot();
    let lastError: any;
    try {
        for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
            try {
                const result = await fn();
                recordSuccess();
                return result;
            } catch (err: any) {
                lastError = err;
                if (attempt < MAX_RETRIES && isRetryable(err)) {
                    const delay = RETRY_BASE_MS * Math.pow(2, attempt);
                    console.warn(`[Chapa] ${label} attempt ${attempt + 1} failed (${err.response?.status || err.code}), retrying in ${delay}ms`);
                    await new Promise(r => setTimeout(r, delay));
                    continue;
                }
                break;
            }
        }
    } finally {
        releaseSlot();
    }
    recordFailure(label);
    throw lastError;
}

// ─── Error message extractor ──────────────────────────────────────────────
function extractChapaError(error: any, fallback: string): string {
    if (error.response?.data) {
        const data = error.response.data;
        if (typeof data.message === 'object' && data.message !== null) {
            const errors = Object.values(data.message);
            if (errors.length > 0 && Array.isArray(errors[0])) return errors[0][0] as string;
            return JSON.stringify(data.message);
        }
        if (typeof data.message === 'string') return data.message;
        if (data.error) return data.error;
    }
    return error.message || fallback;
}

// ─── Types ────────────────────────────────────────────────────────────────
interface InitializePaymentParams {
    amount: number;
    email: string;
    txRef: string;
    firstName: string;
    lastName: string;
    phone?: string;
    returnUrl?: string;
    customization?: { title?: string; description?: string };
}

interface ChapaInitializeResponse {
    status: string;
    message: string;
    data: { checkout_url: string };
}

interface ChapaVerifyResponse {
    status: string;
    message: string;
    data: {
        tx_ref: string;
        amount: number;
        currency: string;
        status: 'success' | 'failed' | 'pending';
        reference: string;
        email: string;
        first_name: string;
        last_name: string;
    };
}

interface ChapaRefundResponse {
    status: string;
    message: string;
    data: {
        tx_ref: string;
        refund_id: string;
        amount: number;
        currency: string;
        status: 'success' | 'failed' | 'pending';
    };
}

// ─── Public API ───────────────────────────────────────────────────────────

/**
 * Initialize a payment with Chapa.
 * Protected by concurrency limiter + retry + circuit breaker.
 */
export const initializePayment = async (params: InitializePaymentParams): Promise<ChapaInitializeResponse> => {
    return withChapa('initialize', async () => {
        try {
            const response = await axios.post<ChapaInitializeResponse>(
                `${CHAPA_BASE_URL}/transaction/initialize`,
                {
                    amount: params.amount,
                    currency: 'ETB',
                    first_name: params.firstName,
                    last_name: params.lastName,
                    phone_number: params.phone,
                    tx_ref: params.txRef,
                    callback_url: CHAPA_CALLBACK_URL,
                    return_url: params.returnUrl || CHAPA_RETURN_URL,
                    customization: {
                        title: params.customization?.title || 'Appointment',
                        description: params.customization?.description || 'Pay for appointment booking',
                        hide_receipt: true
                    }
                },
                {
                    headers: { Authorization: `Bearer ${CHAPA_SECRET_KEY}`, 'Content-Type': 'application/json' },
                    timeout: 15000
                }
            );
            return response.data;
        } catch (error: any) {
            console.error('[Chapa] initialize error:', error.response?.data || error.message);
            throw new Error(extractChapaError(error, 'Failed to initialize payment'));
        }
    });
};

/**
 * Verify a payment with Chapa.
 * Protected by concurrency limiter + retry + circuit breaker.
 */
export const verifyPayment = async (txRef: string): Promise<ChapaVerifyResponse> => {
    return withChapa('verify', async () => {
        try {
            const response = await axios.get<ChapaVerifyResponse>(
                `${CHAPA_BASE_URL}/transaction/verify/${txRef}`,
                {
                    headers: { Authorization: `Bearer ${CHAPA_SECRET_KEY}` },
                    timeout: 10000
                }
            );
            return response.data;
        } catch (error: any) {
            console.error('[Chapa] verify error:', error.response?.data || error.message);
            throw new Error(extractChapaError(error, 'Failed to verify payment'));
        }
    });
};

/**
 * Refund a payment with Chapa.
 * Protected by concurrency limiter + retry + circuit breaker.
 */
export const refundPayment = async (txRef: string, amount?: number, reason?: string): Promise<ChapaRefundResponse> => {
    return withChapa('refund', async () => {
        try {
            const formData = new URLSearchParams();
            if (reason) formData.append('reason', reason);
            if (amount !== undefined) formData.append('amount', amount.toString());

            const response = await axios.post<ChapaRefundResponse>(
                `${CHAPA_BASE_URL}/refund/${txRef}`,
                formData.toString(),
                {
                    headers: {
                        Authorization: `Bearer ${CHAPA_SECRET_KEY}`,
                        'Content-Type': 'application/x-www-form-urlencoded'
                    }
                }
            );
            return response.data;
        } catch (error: any) {
            console.error('[Chapa] refund error:', error.response?.data || error.message);
            throw new Error(extractChapaError(error, 'Failed to process refund'));
        }
    });
};

/**
 * Sanitize description for Chapa API
 * Chapa only allows: letters, numbers, hyphens, underscores, spaces, and dots
 */
export const sanitizeChapaDescription = (text: string): string => {
    return text
        .replace(/[()[\]{}]/g, ' ')
        .replace(/[^a-zA-Z0-9\-_\s.]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
};

/**
 * Generate a unique transaction reference
 */
export const generateTxRef = (): string => {
    return `tx_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
};

export default {
    initializePayment,
    verifyPayment,
    refundPayment,
    generateTxRef,
    sanitizeChapaDescription
};