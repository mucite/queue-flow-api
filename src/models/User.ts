import { Schema, model, Document, Types } from 'mongoose';

export interface IUser extends Document {
    firstName: string;
    fatherName: string;
    grandfatherName?: string; // Optional for clean entry
    phone: string;
    email?: string;
    password?: string; // Optional - can use OTP login
    profilePicture?: string;
    role: 'ADMIN' | 'STAFF' | 'CUSTOMER' | 'PROVIDER';
    walletDebt: number;
    assignedServiceId?: Types.ObjectId;
    assignedServiceIds?: Types.ObjectId[];
    assignedSubCity?: string;
    assignedWoreda?: string;
    assignedDeskNumber?: number;
    staffRoleTitle?: string;
    providerSubCity?: string;
    providerWoreda?: string;
    payoutMethod?: 'BANK' | 'MOBILE';
    payoutAccountName?: string;
    payoutAccountNumber?: string;
    payoutBankName?: string;
    payoutMobileName?: string;
    payoutMobilePhone?: string;
    payoutMobileProvider?: string;
    businessName?: string;
    licenseNumber?: string;
    address?: string;
    buildingName?: string;
    onSiteBookingEnabled?: boolean; // Admin-controlled add-on service
    isFrozen?: boolean;
    frozenAt?: Date;
    frozenReason?: string;
    isActive?: boolean;
    deactivatedAt?: Date;
    deactivatedBy?: Types.ObjectId;
    deletedAt?: Date;
    deletedBy?: Types.ObjectId;
    // Two-Factor Authentication fields
    twoFactorSecret?: string; // Encrypted TOTP secret
    twoFactorEnabled: boolean; // Whether 2FA is active
    twoFactorBackupCodes?: string[]; // Hashed backup codes (optional)
    // Clean Entry & Progressive Verification
    phoneVerified: boolean; // Phone OTP verification status
    phoneVerifiedAt?: Date; // When phone was verified
    verificationStatus: 'NONE' | 'PHONE_ONLY';
    trustScore: number; // 0-100, calculated based on activity
    completedAppointments: number;
    missedAppointments: number;
    // Two-Tier System: Staff-Assisted vs Online Self-Service
    isAssistedUser: boolean; // true = Staff-assisted only (no password needed), false = Online user (password required)
    // Telegram Integration
    telegramId?: string;       // Telegram user ID (sparse unique index)
    telegramChatId?: string;   // For bot messages (= telegramId for private chats)
    telegramLinkedAt?: Date;
    // Preferences
    preferredLanguage?: 'am' | 'en';
}

const UserSchema = new Schema<IUser>({
    firstName: { type: String, required: true },
    fatherName: { type: String, required: true },
    grandfatherName: { type: String, default: '' }, // Optional for clean entry
    phone: { type: String, required: true, unique: true },
    email: { type: String },
    password: { type: String }, // Optional - can use OTP login
    profilePicture: { type: String },
    role: { type: String, enum: ['ADMIN', 'STAFF', 'CUSTOMER', 'PROVIDER'], default: 'CUSTOMER' },
    walletDebt: { type: Number, default: 0 },
    assignedServiceId: { type: Schema.Types.ObjectId, ref: 'Service' },
    assignedServiceIds: [{ type: Schema.Types.ObjectId, ref: 'Service' }],
    assignedSubCity: { type: String },
    assignedWoreda: { type: String },
    assignedDeskNumber: { type: Number },
    staffRoleTitle: { type: String },
    providerSubCity: { type: String },
    providerWoreda: { type: String },
    payoutMethod: { type: String, enum: ['BANK', 'MOBILE'] },
    payoutAccountName: { type: String },
    payoutAccountNumber: { type: String },
    payoutBankName: { type: String },
    payoutMobileName: { type: String },
    payoutMobilePhone: { type: String },
    payoutMobileProvider: { type: String },
    businessName: { type: String },
    licenseNumber: { type: String, unique: true, sparse: true },
    address: { type: String },
    buildingName: { type: String },
    onSiteBookingEnabled: { type: Boolean, default: false }, // Admin-controlled add-on service: +1 ETB per booking
    isFrozen: { type: Boolean, default: false },
    frozenAt: { type: Date },
    frozenReason: { type: String },
    isActive: { type: Boolean, default: true },
    deactivatedAt: { type: Date },
    deactivatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    deletedAt: { type: Date },
    deletedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    // Two-Factor Authentication fields
    twoFactorSecret: { type: String }, // Encrypted TOTP secret
    twoFactorEnabled: { type: Boolean, default: false }, // Whether 2FA is active
    twoFactorBackupCodes: [{ type: String }], // Hashed backup codes (optional)
    // Clean Entry & Progressive Verification
    phoneVerified: { type: Boolean, default: false },
    phoneVerifiedAt: { type: Date },
    verificationStatus: { type: String, enum: ['NONE', 'PHONE_ONLY'], default: 'NONE' },
    trustScore: { type: Number, default: 0 },
    completedAppointments: { type: Number, default: 0 },
    missedAppointments: { type: Number, default: 0 },
    // Two-Tier System: Staff-Assisted vs Online Self-Service
    isAssistedUser: { type: Boolean, default: false }, // false = Online user (default), true = Staff-assisted only
    // Telegram Integration
    telegramId: { type: String },
    telegramChatId: { type: String },
    telegramLinkedAt: { type: Date },
    // Preferences
    preferredLanguage: { type: String, enum: ['am', 'en'], default: 'am' },
}, { timestamps: true });

// Telegram sparse unique index
UserSchema.index({ telegramId: 1 }, { sparse: true, unique: true });

// Performance indexes for role-based queries
UserSchema.index({ role: 1, isActive: 1 });
UserSchema.index({ role: 1, deletedAt: 1 });
// Text index for provider name search (weighted for relevance)
UserSchema.index(
    {
        firstName: 'text',
        fatherName: 'text',
        businessName: 'text'
    },
    {
        weights: {
            businessName: 10,  // Business name most important
            firstName: 5,
            fatherName: 5
        },
        name: 'user_text_search'
    }
);

export default model<IUser>('User', UserSchema);
