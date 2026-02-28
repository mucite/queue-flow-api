import { Schema, model, Document, Types } from 'mongoose';

export interface IUser extends Document {
    firstName: string;
    fatherName: string;
    grandfatherName?: string;
    phone: string;
    email?: string;
    password?: string;
    profilePicture?: string;
    role: 'ADMIN' | 'STAFF' | 'CUSTOMER' | 'PROVIDER';
    walletDebt: number;
    providerDebt: number;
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
    onSiteBookingEnabled?: boolean;
    isFrozen?: boolean;
    frozenAt?: Date;
    frozenReason?: string;
    isActive?: boolean;
    deactivatedAt?: Date;
    deactivatedBy?: Types.ObjectId;
    deletedAt?: Date;
    deletedBy?: Types.ObjectId;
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
    telegramId?: string;
    telegramChatId?: string;
    telegramLinkedAt?: Date;
    preferredLanguage?: 'am' | 'en';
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
    walletDebt: { type: Number, default: 0 },
    providerDebt: { type: Number, default: 0 },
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
    onSiteBookingEnabled: { type: Boolean, default: false },
    isFrozen: { type: Boolean, default: false },
    frozenAt: { type: Date },
    frozenReason: { type: String },
    isActive: { type: Boolean, default: true },
    deactivatedAt: { type: Date },
    deactivatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    deletedAt: { type: Date },
    deletedBy: { type: Schema.Types.ObjectId, ref: 'User' },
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
    telegramId: { type: String },
    telegramChatId: { type: String },
    telegramLinkedAt: { type: Date },
    preferredLanguage: { type: String, enum: ['am', 'en'], default: 'am' },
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

export default model<IUser>('User', UserSchema);
