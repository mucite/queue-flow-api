import { Schema, model, Document, Types } from 'mongoose';

export interface IWalletTransaction extends Document {
    userId: Types.ObjectId;
    appointmentId?: Types.ObjectId;
    type: 'PAYMENT' | 'REFUND' | 'DEBT' | 'DEBT_PAYMENT' | 'DEBT_FORGIVENESS';
    reason?: string;
    reasonFormatted?: string;
    description?: string;
    amount: number;
    debtAmount?: number;
    chapaReference?: string;
    forgivenBy?: Types.ObjectId;
    createdAt: Date;
}

const WalletTransactionSchema = new Schema<IWalletTransaction>({
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    appointmentId: { type: Schema.Types.ObjectId, ref: 'Appointment' },
    type: { type: String, enum: ['PAYMENT','REFUND','DEBT','DEBT_PAYMENT','DEBT_FORGIVENESS'], required: true },
    reason: { type: String },
    reasonFormatted: { type: String },
    description: { type: String },
    amount: { type: Number, required: true },
    debtAmount: { type: Number },
    chapaReference: { type: String },
    forgivenBy: { type: Schema.Types.ObjectId, ref: 'User' },
    createdAt: { type: Date, default: Date.now }
});

// Performance indexes for wallet queries
WalletTransactionSchema.index({ userId: 1, createdAt: -1 });
WalletTransactionSchema.index({ type: 1, createdAt: -1 });
WalletTransactionSchema.index({ userId: 1, type: 1, createdAt: -1 }); // Compound index for filtered queries

/**
 * Helper function to format transaction reason as human-readable text
 */
export function formatTransactionReason(reason?: string): string {
    if (!reason) return '';

    const reasonMap: Record<string, string> = {
        // No-show related
        'NO_SHOW_TIMEOUT': 'No Show (Timeout after 3 hours)',
        'NO_SHOW': 'No Show',
        'NO_SHOW_PENALTY': 'No Show Penalty',

        // Cancellation related
        'EARLY_CANCEL_REFUND': 'Cancellation Refund',

        // Payment related
        'BOOKING_FEE': 'Booking Fee',
        'DEBT_PAYMENT': 'Debt Payment',
        'DEBT_CLEARANCE': 'Debt Cleared',

        // Admin actions
        'DEBT_FORGIVENESS': 'Debt Forgiven by Admin',
        'ADMIN_FORGIVENESS': 'Debt Forgiven by Admin',
        'FORGIVEN': 'Debt Forgiven',

        // Provider fees
        'ON_SITE_BOOKING_FEE': 'On-Site Booking Fee (+1br platform add-on)',

        // Provider no-show
        'PROVIDER_NO_SHOW_REFUND': 'Full Refund - Provider Did Not Show',
        'PROVIDER_NO_SHOW_COMPENSATION': 'Debt Relief - Provider No-Show Compensation',
        'PROVIDER_NO_SHOW_PENALTY': 'Provider No-Show Penalty',

        // Other
        'PARTIAL_CANCEL_REFUND': 'Cancellation Refund'
    };

    return reasonMap[reason] || reason;
}

export default model<IWalletTransaction>('WalletTransaction', WalletTransactionSchema);
