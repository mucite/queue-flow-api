import axios from 'axios';
import { CHAPA_SECRET_KEY, CHAPA_CALLBACK_URL, CHAPA_RETURN_URL } from '../config/env.js';

const CHAPA_BASE_URL = 'https://api.chapa.co/v1';

interface InitializePaymentParams {
    amount: number;
    email: string;
    txRef: string;
    firstName: string;
    lastName: string;
    phone?: string;
    returnUrl?: string;
    customization?: {
        title?: string;
        description?: string;
    };
}

interface ChapaInitializeResponse {
    status: string;
    message: string;
    data: {
        checkout_url: string;
    };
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

/**
 * Initialize a payment with Chapa
 */
export const initializePayment = async (params: InitializePaymentParams): Promise<ChapaInitializeResponse> => {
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
                    description: params.customization?.description || 'Pay for appointment booking'
                }
            },
            {
                headers: {
                    Authorization: `Bearer ${CHAPA_SECRET_KEY}`,
                    'Content-Type': 'application/json'
                },
                timeout: 15000 // 15 second timeout
            }
        );

        return response.data;
    } catch (error: any) {
        console.error('Chapa initialization error:', error.response?.data || error.message);

        // Extract error message from Chapa's nested response structure
        let errorMessage = 'Failed to initialize payment';

        if (error.response?.data) {
            const data = error.response.data;

            // Chapa returns validation errors as: { message: { 'field': ['error'] }, status: 'failed' }
            if (typeof data.message === 'object' && data.message !== null) {
                // Extract first validation error
                const errors = Object.values(data.message);
                if (errors.length > 0 && Array.isArray(errors[0])) {
                    errorMessage = errors[0][0] as string;
                } else {
                    errorMessage = JSON.stringify(data.message);
                }
            } else if (typeof data.message === 'string') {
                errorMessage = data.message;
            } else if (data.error) {
                errorMessage = data.error;
            }
        } else if (error.message) {
            errorMessage = error.message;
        }

        throw new Error(errorMessage);
    }
};

/**
 * Verify a payment with Chapa
 */
export const verifyPayment = async (txRef: string): Promise<ChapaVerifyResponse> => {
    try {
        const response = await axios.get<ChapaVerifyResponse>(
            `${CHAPA_BASE_URL}/transaction/verify/${txRef}`,
            {
                headers: {
                    Authorization: `Bearer ${CHAPA_SECRET_KEY}`
                },
                timeout: 10000 // 10 second timeout
            }
        );

        return response.data;
    } catch (error: any) {
        console.error('Chapa verification error:', error.response?.data || error.message);

        // Extract error message from Chapa's nested response structure
        let errorMessage = 'Failed to verify payment';

        if (error.response?.data) {
            const data = error.response.data;

            if (typeof data.message === 'object' && data.message !== null) {
                const errors = Object.values(data.message);
                if (errors.length > 0 && Array.isArray(errors[0])) {
                    errorMessage = errors[0][0] as string;
                } else {
                    errorMessage = JSON.stringify(data.message);
                }
            } else if (typeof data.message === 'string') {
                errorMessage = data.message;
            } else if (data.error) {
                errorMessage = data.error;
            }
        } else if (error.message) {
            errorMessage = error.message;
        }

        throw new Error(errorMessage);
    }
};

/**
 * Refund a payment with Chapa
 * @param txRef - Transaction reference from Chapa
 * @param amount - Amount to refund (optional, full refund if omitted)
 * @param reason - Reason for refund (optional)
 */
export const refundPayment = async (txRef: string, amount?: number, reason?: string): Promise<ChapaRefundResponse> => {
    try {
        // Build form-encoded body
        const formData = new URLSearchParams();
        if (reason) {
            formData.append('reason', reason);
        }
        if (amount !== undefined) {
            formData.append('amount', amount.toString());
        }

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
        console.error('Chapa refund error:', error.response?.data || error.message);

        // Extract error message from Chapa's nested response structure
        let errorMessage = 'Failed to process refund';

        if (error.response?.data) {
            const data = error.response.data;

            if (typeof data.message === 'object' && data.message !== null) {
                const errors = Object.values(data.message);
                if (errors.length > 0 && Array.isArray(errors[0])) {
                    errorMessage = errors[0][0] as string;
                } else {
                    errorMessage = JSON.stringify(data.message);
                }
            } else if (typeof data.message === 'string') {
                errorMessage = data.message;
            } else if (data.error) {
                errorMessage = data.error;
            }
        } else if (error.message) {
            errorMessage = error.message;
        }

        throw new Error(errorMessage);
    }
};

/**
 * Sanitize description for Chapa API
 * Chapa only allows: letters, numbers, hyphens, underscores, spaces, and dots
 */
export const sanitizeChapaDescription = (text: string): string => {
    // Replace parentheses and other special chars with spaces
    return text
        .replace(/[()[\]{}]/g, ' ')  // Replace brackets/parens with space
        .replace(/[^a-zA-Z0-9\-_\s.]/g, '')  // Remove any other disallowed chars
        .replace(/\s+/g, ' ')  // Collapse multiple spaces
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