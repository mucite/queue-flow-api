import { Schema, model, Document, Types } from 'mongoose';

export interface IUser extends Document {
    firstName: string;
    fatherName: string;
    grandfatherName: string;
    phone: string;
    email?: string;
    fin?: string; // Fayda ID
    password: string;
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
    // Telegram Integration
    telegramChatId?: number; // Telegram user ID for notifications
    telegramUsername?: string; // Telegram username
    telegramLinkedAt?: Date; // When Telegram was linked
    isPhoneVerified?: boolean; // Phone verification status
}

const UserSchema = new Schema<IUser>({
    firstName: { type: String, required: true },
    fatherName: { type: String, required: true },
    grandfatherName: { type: String, required: true },
    phone: { type: String, required: true, unique: true },
    email: { type: String },
    fin: { type: String, unique: true, sparse: true },
    password: { type: String, required: true },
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
    // Telegram Integration
    telegramChatId: { type: Number, unique: true, sparse: true },
    telegramUsername: { type: String },
    telegramLinkedAt: { type: Date },
    isPhoneVerified: { type: Boolean, default: false }
});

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
