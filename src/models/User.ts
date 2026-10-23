import { Schema, model, Document, Types } from 'mongoose';
import { cacheService } from '../services/cache.service.js';

interface IUser extends Document {
    firstName: string;
    fatherName: string;
    grandfatherName?: string;
    phone: string;
    email?: string;
    password?: string;
    profilePicture?: string;
    role: 'ADMIN' | 'STAFF' | 'CUSTOMER' | 'PROVIDER';
    /** Set when a password was issued for someone rather than chosen by them. */
    mustChangePassword?: boolean;
    /** Sessions issued before this are rejected. Absent until the first change. */
    passwordChangedAt?: Date;
    assignedServiceId?: Types.ObjectId;
    assignedServiceIds?: Types.ObjectId[];
    assignedSubCity?: string;
    assignedWoreda?: string;
    assignedDeskNumber?: number;
    staffRoleTitle?: string;
    providerSubCity?: string;
    providerWoreda?: string;
    businessName?: string;
    licenseNumber?: string;
    address?: string;
    buildingName?: string;
    isFrozen?: boolean;
    frozenAt?: Date;
    frozenReason?: string;
    isActive?: boolean;
    deactivatedAt?: Date;
    deactivatedBy?: Types.ObjectId;
    deletedAt?: Date;
    deletedBy?: Types.ObjectId;
    deletedPhone?: string;
    deletedLicenseNumber?: string;
    deletedTelegramId?: string;
    twoFactorSecret?: string;
    twoFactorEnabled: boolean;
    twoFactorBackupCodes?: string[];
    phoneVerified: boolean;
    phoneVerifiedAt?: Date;
    verificationStatus: 'NONE' | 'PHONE_ONLY';
    trustScore: number;
    completedAppointments: number;
    missedAppointments: number;
    isAssistedUser: boolean;
    isWalkInPlaceholder?: boolean;
    approvalNoticeServiceId?: Types.ObjectId;
    telegramId?: string;
    /**
     * Whether the owner ever chose this password.
     *
     * A Telegram signup stores random bytes so nobody has to invent a password
     * to book, which means the account has a password nobody knows. Absent or
     * true means a real one was set; false means the web flow should offer to
     * set one rather than let the person fail at a login they cannot pass.
     */
    passwordSet?: boolean;
    telegramChatId?: string;
    // Provider Telegram linking: a one-time deep-link code, stored hashed so a
    // leaked database row cannot be replayed into someone else's chat.
    telegramLinkCodeHash?: string;
    telegramLinkCodeExpiresAt?: Date;
    telegramLinkedAt?: Date;
    preferredLanguage?: 'am' | 'en';
    preferredTier?: 'STARTER' | 'GROWTH' | 'PRO';
    /** A clinic patients must not find in lists (the sales demo); its direct link still works */
    hiddenFromPatients?: boolean;
}

const UserSchema = new Schema<IUser>({
    firstName: { type: String, required: true },
    fatherName: { type: String, required: true },
    grandfatherName: { type: String, default: '' },
    phone: { type: String, required: true, unique: true },
    email: { type: String },
    password: { type: String },
    profilePicture: { type: String },
    role: { type: String, enum: ['ADMIN', 'STAFF', 'CUSTOMER', 'PROVIDER'], default: 'CUSTOMER' },
    mustChangePassword: { type: Boolean, default: false },
    passwordChangedAt: { type: Date },
    assignedServiceId: { type: Schema.Types.ObjectId, ref: 'Service' },
    assignedServiceIds: [{ type: Schema.Types.ObjectId, ref: 'Service' }],
    assignedSubCity: { type: String },
    assignedWoreda: { type: String },
    assignedDeskNumber: { type: Number },
    staffRoleTitle: { type: String },
    providerSubCity: { type: String },
    providerWoreda: { type: String },
    businessName: { type: String },
    licenseNumber: { type: String, unique: true, sparse: true },
    address: { type: String },
    buildingName: { type: String },
    isFrozen: { type: Boolean, default: false },
    frozenAt: { type: Date },
    frozenReason: { type: String },
    isActive: { type: Boolean, default: true },
    deactivatedAt: { type: Date },
    deactivatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    deletedAt: { type: Date },
    deletedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    // A deleted account gives up its unique identifiers so the same person can
    // register again; the originals are kept here for support and audit.
    deletedPhone: { type: String },
    deletedLicenseNumber: { type: String },
    deletedTelegramId: { type: String },
    twoFactorSecret: { type: String },
    twoFactorEnabled: { type: Boolean, default: false },
    twoFactorBackupCodes: [{ type: String }],
    phoneVerified: { type: Boolean, default: false },
    phoneVerifiedAt: { type: Date },
    verificationStatus: { type: String, enum: ['NONE', 'PHONE_ONLY'], default: 'NONE' },
    trustScore: { type: Number, default: 0 },
    completedAppointments: { type: Number, default: 0 },
    missedAppointments: { type: Number, default: 0 },
    isAssistedUser: { type: Boolean, default: false },
    // One per business: stands in for walk-ins with no phone, who are known
    // only by the patient name on their appointment. Never logs in, never
    // gets SMS, never collects no-shows.
    isWalkInPlaceholder: { type: Boolean, default: false },
    // The service whose approval carried the one 'your account is approved'
    // message to this provider. Approval is per service, but the message is
    // about the account: a clinic with four services got it four times.
    approvalNoticeServiceId: { type: Schema.Types.ObjectId, ref: 'Service' },
    telegramId: { type: String },
    // Absent on every account that predates this, which is correct: they all
    // set their own password at registration.
    passwordSet: { type: Boolean },
    telegramChatId: { type: String },
    telegramLinkCodeHash: { type: String, index: true, sparse: true },
    telegramLinkCodeExpiresAt: { type: Date },
    telegramLinkedAt: { type: Date },
    preferredLanguage: { type: String, enum: ['am', 'en'], default: 'am' },
    preferredTier: { type: String, enum: ['STARTER', 'GROWTH', 'PRO'] },
    hiddenFromPatients: { type: Boolean, default: false },
}, { timestamps: true });

UserSchema.index({ telegramId: 1 }, { sparse: true, unique: true });
UserSchema.index({ role: 1, isActive: 1 });
UserSchema.index({ role: 1, deletedAt: 1 });
UserSchema.index(
    {
        firstName: 'text',
        fatherName: 'text',
        businessName: 'text'
    },
    {
        weights: {
            businessName: 10,
            firstName: 5,
            fatherName: 5
        },
        name: 'user_text_search'
    }
);

// Any password change on an existing account ends the sessions issued before it.
// Accounts that never changed their password have no value, so their sessions
// are untouched.
UserSchema.pre('save', function () {
    if (!this.isNew && this.isModified('password')) {
        this.passwordChangedAt = new Date();
        this.$locals.passwordChanged = true;
    }
});

// The auth middleware caches passwordChangedAt for 60s; drop it so old sessions
// stop working immediately rather than up to a minute later.
UserSchema.post('save', async function () {
    if (this.$locals.passwordChanged) {
        delete this.$locals.passwordChanged;
        await cacheService.invalidateUserStatus(String(this._id));
    }
});

export default model<IUser>('User', UserSchema);