import { NO_SHOW_FEE, PLATFORM_NO_SHOW_SHARE, PROVIDER_NO_SHOW_SHARE, LAST_MINUTE_CANCEL_FEE, DEFAULT_BOOKING_FEE } from '../config/env.js';

/**
 * FinancialService - Centralized business logic for all financial calculations
 *
 * Eliminates code duplication and ensures consistent fee calculations across the application
 */
export class FinancialService {
    /**
     * Calculate no-show penalty split between platform and provider
     * @param totalFee - Total no-show fee to split
     * @returns Object with platformShare and providerShare
     */
    static calculateNoShowSplit(totalFee: number): { platformShare: number; providerShare: number } {
        const platformShare = Math.max(0, Math.min(totalFee, PLATFORM_NO_SHOW_SHARE));
        const remaining = Math.max(0, totalFee - platformShare);
        const providerBase = Math.max(0, Math.min(remaining, PROVIDER_NO_SHOW_SHARE));
        const providerShare = providerBase + Math.max(0, remaining - providerBase);

        return { platformShare, providerShare };
    }

    /**
     * Calculate booking fee split between platform and provider
     * @param bookingFee - Total booking fee
     * @param platformPercentage - Platform's percentage (0-100)
     * @returns Object with platformShare and providerShare
     */
    static calculateBookingFeeSplit(bookingFee: number, platformPercentage: number = 30): { platformShare: number; providerShare: number } {
        const platformShare = Math.round((bookingFee * platformPercentage) / 100);
        const providerShare = bookingFee - platformShare;

        return { platformShare, providerShare };
    }

    /**
     * Get the appropriate penalty fee based on penalty type
     * @param penaltyType - Type of penalty
     * @returns Penalty amount
     */
    static getPenaltyAmount(penaltyType: 'NO_SHOW' | 'LATE_CANCEL'): number {
        switch (penaltyType) {
            case 'NO_SHOW':
                return NO_SHOW_FEE;
            case 'LATE_CANCEL':
                return LAST_MINUTE_CANCEL_FEE;
            default:
                return 0;
        }
    }

    /**
     * Calculate refund amount based on cancellation timing
     * @param bookingFee - Original booking fee
     * @param appointmentDate - Scheduled appointment date
     * @param cancellationDate - When cancellation occurred
     * @param lastMinuteWindowHours - Hours before appointment considered "last minute"
     * @returns Refund amount
     */
    static calculateCancellationRefund(
        bookingFee: number,
        appointmentDate: Date | string,
        cancellationDate: Date = new Date(),
        lastMinuteWindowHours: number = 2
    ): { refundAmount: number; penaltyAmount: number; isLastMinute: boolean } {
        const apptTime = new Date(appointmentDate).getTime();
        const cancelTime = new Date(cancellationDate).getTime();
        const hoursUntilAppointment = (apptTime - cancelTime) / (1000 * 60 * 60);

        const isLastMinute = hoursUntilAppointment < lastMinuteWindowHours;
        const penaltyAmount = isLastMinute ? LAST_MINUTE_CANCEL_FEE : 0;
        const refundAmount = Math.max(0, bookingFee - penaltyAmount);

        return { refundAmount, penaltyAmount, isLastMinute };
    }

    /**
     * Apply debt to user's wallet balance
     * @param currentDebt - User's current debt
     * @param newDebt - New debt to add
     * @returns Updated debt amount
     */
    static applyDebt(currentDebt: number, newDebt: number): number {
        return Math.max(0, currentDebt + newDebt);
    }

    /**
     * Apply payment to user's debt (reduces debt)
     * @param currentDebt - User's current debt
     * @param paymentAmount - Amount being paid
     * @returns Object with newDebt and amountApplied
     */
    static applyPaymentToDebt(currentDebt: number, paymentAmount: number): { newDebt: number; amountApplied: number } {
        const amountApplied = Math.min(currentDebt, paymentAmount);
        const newDebt = Math.max(0, currentDebt - amountApplied);

        return { newDebt, amountApplied };
    }

    /**
     * Calculate total amount to charge considering existing debt
     * @param baseAmount - Base amount for current transaction
     * @param currentDebt - User's current debt
     * @returns Total amount to charge
     */
    static calculateTotalCharge(baseAmount: number, currentDebt: number = 0): number {
        return baseAmount + currentDebt;
    }

    /**
     * Validate booking fee is within acceptable range
     * @param fee - Fee to validate
     * @param min - Minimum acceptable fee
     * @param max - Maximum acceptable fee
     * @returns true if valid, false otherwise
     */
    static isValidBookingFee(fee: number, min: number = 0, max: number = 1000): boolean {
        return Number.isFinite(fee) && fee >= min && fee <= max;
    }

    /**
     * Format currency for display (Ethiopian Birr)
     * @param amount - Amount to format
     * @returns Formatted string
     */
    static formatCurrency(amount: number): string {
        return `${amount.toFixed(2)} ETB`;
    }

    /**
     * Calculate provider earnings after platform fee
     * @param totalRevenue - Total revenue collected
     * @param platformPercentage - Platform's percentage
     * @returns Provider's net earnings
     */
    static calculateProviderEarnings(totalRevenue: number, platformPercentage: number = 30): number {
        const platformFee = (totalRevenue * platformPercentage) / 100;
        return Math.max(0, totalRevenue - platformFee);
    }

    /**
     * Calculate transaction summary for reporting
     * @param transactions - Array of transactions with amounts
     * @returns Summary object
     */
    static calculateTransactionSummary(transactions: Array<{ amount: number; type: string }>): {
        totalIncome: number;
        totalRefunds: number;
        totalDebt: number;
        netAmount: number;
    } {
        const summary = {
            totalIncome: 0,
            totalRefunds: 0,
            totalDebt: 0,
            netAmount: 0,
        };

        for (const txn of transactions) {
            if (txn.type === 'PAYMENT') {
                summary.totalIncome += txn.amount;
            } else if (txn.type === 'REFUND') {
                summary.totalRefunds += txn.amount;
            } else if (txn.type === 'DEBT') {
                summary.totalDebt += txn.amount;
            }
        }

        summary.netAmount = summary.totalIncome - summary.totalRefunds - summary.totalDebt;
        return summary;
    }
}

// Export singleton instance for convenience
export const financialService = new FinancialService();
