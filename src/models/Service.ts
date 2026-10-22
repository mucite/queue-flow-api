import { Schema, model, Document, Types } from 'mongoose';
import { CATEGORY_VALUES, type ServiceCategory } from '../config/categories.js';

interface IBreakPeriod {
    startTime: string;
    endTime: string;
    type: 'lunch' | 'coffee' | 'meeting' | 'custom';
    label?: string;
    daysOfWeek?: number[]; // 0=Sunday, 1=Monday, ..., 6=Saturday
}

interface IService extends Document {
    name: string;
    subCity: string;
    woreda: string;
    providerName?: string;

    // Phased rollout fields
    category?: ServiceCategory;
    priority?: 1 | 2 | 3; // 1 = MVP, 2 = Phase 2, 3 = Phase 3
    isActive?: boolean; // For gradual rollout
    goLiveDate?: Date;
    branch?: string; // e.g., "Bole Branch", "Megenagna Office"

    slotInterval?: number;
    deskCount?: number;
    /** Own short label for each desk, by number (index 0 = desk 1), e.g. "204"; blank shows the number */
    deskLabels?: string[];
    dailyCapacity?: number; // Auto-calculated from deskCount + hours + slotInterval
    status?: 'PENDING' | 'ACTIVE' | 'DECLINED';
    providerUserId?: Types.ObjectId;
    address?: string;
    buildingName?: string;
    area?: string;
    landmark?: string;
    mapUrl?: string;
    publicSlug?: string;
    // Origins permitted to frame this service's booking widget. Empty means
    // nobody: framing is refused until a provider names a site, so a service is
    // never embeddable by accident.
    embedAllowedOrigins?: string[];
    availableDays?: number[];
    startTime?: string;
    endTime?: string;
    breakPeriods?: IBreakPeriod[];

    walkInBookingEnabled?: boolean; // when false, staff cannot create walk-in assisted bookings
    onlineBookingEnabled?: boolean; // when false, only staff book it: reached by walk-in or by being sent on (lab, pharmacy, doctor)
    maxWalkInsPerDay?: number; // 0 = unlimited, N = cap daily walk-in assisted bookings per staff
    maxOnlinePerDay?: number; // unset/0 = no cap; N = online bookings per day, the rest kept for walk-ins

    // Scam / fraud prevention — per-service opt-in ID binding
    requireIdVerification?: boolean;
    acceptedIdTypes?: ('FAYDA' | 'KEBELE' | 'PASSPORT' | 'DRIVER_LICENSE')[];

    // Analytics
    totalBookings?: number;
    avgWaitTime?: number;

    // Approval / decline notification bookkeeping. Delivery is tracked so an
    // undelivered decision can be retried instead of being lost with the request.
    decisionNotify?: {
        kind: 'APPROVED' | 'DECLINED';
        decidedAt: Date;
        reason?: string;
        attempts?: number;
        notifiedAt?: Date;
        // COVERED: another service of the same business already carried the
        // 'your account is approved' message, so this one sent nothing
        channel?: 'TELEGRAM' | 'SMS' | 'COVERED';
        lastAttemptAt?: Date;
        lastError?: string;
    };

    deletedAt?: Date;
    deletedBy?: Types.ObjectId;
}

const ServiceSchema = new Schema<IService>({
    name: String,
    subCity: String,
    woreda: String,
    providerName: String,

    // Phased rollout fields
    category: {
        type: String,
        enum: CATEGORY_VALUES
    },
    priority: { type: Number, enum: [1, 2, 3], default: 3 },
    isActive: { type: Boolean, default: true },
    goLiveDate: { type: Date },
    branch: { type: String },

    slotInterval: { type: Number, default: 30 },
    deskCount: { type: Number, default: 1 },
    deskLabels: { type: [String], default: undefined },
    dailyCapacity: { type: Number },
    status: { type: String, enum: ['PENDING', 'ACTIVE', 'DECLINED'], default: 'PENDING' },
    providerUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    address: { type: String },
    buildingName: { type: String },
    area: { type: String },
    landmark: { type: String },
    mapUrl: { type: String },
    publicSlug: { type: String, unique: true, sparse: true },
    embedAllowedOrigins: { type: [String], default: [] },
    availableDays: { type: [Number], default: [1, 2, 3, 4, 5, 6] },
    startTime: { type: String, default: '08:00' },
    endTime: { type: String, default: '17:00' },
    breakPeriods: [{
        startTime: { type: String, required: true },
        endTime: { type: String, required: true },
        type: {
            type: String,
            enum: ['lunch', 'coffee', 'meeting', 'custom'],
            default: 'custom'
        },
        label: { type: String },
        daysOfWeek: [{ type: Number, min: 0, max: 6 }]
    }],

    walkInBookingEnabled: { type: Boolean, default: true },
    onlineBookingEnabled: { type: Boolean, default: true },
    maxWalkInsPerDay: { type: Number, min: 0 },
    maxOnlinePerDay: { type: Number, min: 0 },

    requireIdVerification: { type: Boolean, default: false },
    acceptedIdTypes: {
        type: [{ type: String, enum: ['FAYDA', 'KEBELE', 'PASSPORT', 'DRIVER_LICENSE'] }],
        default: ['FAYDA', 'KEBELE']
    },

    // Analytics
    totalBookings: { type: Number, default: 0 },
    avgWaitTime: { type: Number, default: 0 },

    decisionNotify: {
        kind: { type: String, enum: ['APPROVED', 'DECLINED'] },
        decidedAt: { type: Date },
        reason: { type: String },
        attempts: { type: Number, default: 0 },
        notifiedAt: { type: Date },
        channel: { type: String, enum: ['TELEGRAM', 'SMS', 'COVERED'] },
        lastAttemptAt: { type: Date },
        lastError: { type: String }
    },

    deletedAt: { type: Date },
    deletedBy: { type: Schema.Types.ObjectId, ref: 'User' }
});

ServiceSchema.index({ providerUserId: 1, deletedAt: 1 });
ServiceSchema.index({ status: 1, subCity: 1, woreda: 1, deletedAt: 1 });
ServiceSchema.index({ name: 1, providerName: 1 });
ServiceSchema.index({ deletedAt: 1 });
// Retry sweep: undelivered decisions, newest decision first
ServiceSchema.index({ 'decisionNotify.notifiedAt': 1, 'decisionNotify.decidedAt': 1 });
// New indexes for phased rollout
ServiceSchema.index({ category: 1, priority: 1, isActive: 1 });
ServiceSchema.index({ priority: 1, isActive: 1, status: 1 });
ServiceSchema.index({ category: 1, subCity: 1, woreda: 1 });
// Text index for search functionality (optimized with weights)
ServiceSchema.index(
    {
        name: 'text',
        providerName: 'text',
        subCity: 'text',
        woreda: 'text',
        area: 'text',
        landmark: 'text',
        address: 'text',
        buildingName: 'text'
    },
    {
        weights: {
            name: 10,           // Service name most important
            providerName: 7,    // Provider name second priority
            area: 5,            // Neighborhood — what users actually search
            landmark: 4,        // "behind Friendship Building"
            subCity: 3,         // Location fields moderate importance
            woreda: 2,
            address: 2,
            buildingName: 1     // Building name least important
        },
        name: 'service_text_search'
    }
);

// Auto-calculate daily capacity before saving
ServiceSchema.pre('save', function() {
    if (this.deskCount && this.slotInterval && this.startTime && this.endTime) {
        const startMinutes = parseTime(this.startTime);
        const endMinutes = parseTime(this.endTime);

        if (startMinutes !== null && endMinutes !== null && endMinutes > startMinutes) {
            let totalMinutes = endMinutes - startMinutes;

            // Subtract break period durations (assuming breaks apply to all days for capacity calc)
            if (this.breakPeriods && this.breakPeriods.length > 0) {
                for (const breakPeriod of this.breakPeriods) {
                    const breakStart = parseTime(breakPeriod.startTime);
                    const breakEnd = parseTime(breakPeriod.endTime);
                    if (breakStart !== null && breakEnd !== null && breakEnd > breakStart) {
                        totalMinutes -= (breakEnd - breakStart);
                    }
                }
            }

            const slotsPerDesk = Math.floor(totalMinutes / this.slotInterval);
            this.dailyCapacity = slotsPerDesk * this.deskCount;
        }
    }
});

function parseTime(timeStr: string): number | null {
    const match = timeStr.match(/^(\d{2}):(\d{2})$/);
    if (!match) return null;
    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    return hours * 60 + minutes;
}

export default model<IService>('Service', ServiceSchema);
