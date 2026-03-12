/**
 * Admin Account Seed Script
 *
 * Usage:
 *   tsx src/seed/adminSeed.ts create  --phone 0911234567 --password secret123 --first Abebe --father Kebede
 *   tsx src/seed/adminSeed.ts delete  --phone 0911234567
 *   tsx src/seed/adminSeed.ts set-password --phone 0911234567 --password newpass123
 *   tsx src/seed/adminSeed.ts set-phone   --phone 0911234567 --new-phone 0922345678
 *   tsx src/seed/adminSeed.ts list
 */

import 'dotenv/config';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';

// ── Inline User model (avoid import chain pulling in full app) ──────────────
const UserSchema = new mongoose.Schema({
    firstName:    { type: String, required: true },
    fatherName:   { type: String, required: true },
    phone:        { type: String, required: true, unique: true },
    password:     { type: String },
    role:         { type: String, default: 'ADMIN' },
    isActive:     { type: Boolean, default: true },
    phoneVerified:{ type: Boolean, default: true },
    twoFactorEnabled: { type: Boolean, default: false },
    walletDebt:   { type: Number, default: 0 },
    providerDebt: { type: Number, default: 0 },
    trustScore:   { type: Number, default: 100 },
    completedAppointments: { type: Number, default: 0 },
    missedAppointments:    { type: Number, default: 0 },
    isAssistedUser: { type: Boolean, default: false },
    verificationStatus: { type: String, default: 'PHONE_ONLY' },
    deletedAt:    { type: Date },
}, { timestamps: true });

const User = mongoose.models.User || mongoose.model('User', UserSchema);

// ── Helpers ──────────────────────────────────────────────────────────────────
function arg(name: string): string | undefined {
    const idx = process.argv.indexOf(name);
    return idx !== -1 ? process.argv[idx + 1] : undefined;
}

function normalizePhone(phone: string): string {
    const digits = phone.replace(/\D/g, '');
    if (digits.startsWith('251') && digits.length === 12) return '0' + digits.slice(3);
    if (digits.startsWith('9') && digits.length === 9) return '0' + digits;
    return digits;
}

async function connect() {
    const uri = process.env.MONGO_URI;
    if (!uri) throw new Error('MONGO_URI is not set in .env');
    await mongoose.connect(uri);
    console.log('✅ Connected to MongoDB');
}

async function disconnect() {
    await mongoose.disconnect();
}

// ── Commands ──────────────────────────────────────────────────────────────────
async function create() {
    const phone    = arg('--phone');
    const password = arg('--password');
    const first    = arg('--first')  || arg('--firstName');
    const father   = arg('--father') || arg('--fatherName');

    if (!phone || !password || !first || !father) {
        console.error('Usage: create --phone <phone> --password <pass> --first <firstName> --father <fatherName>');
        process.exit(1);
    }

    const normalized = normalizePhone(phone);
    const existing = await User.findOne({ phone: normalized });
    if (existing) {
        if (existing.deletedAt) {
            // Restore soft-deleted admin
            existing.deletedAt = undefined;
            existing.isActive = true;
            existing.password = await bcrypt.hash(password, 10);
            await existing.save();
            console.log(`✅ Restored previously deleted admin: ${normalized}`);
        } else {
            console.error(`❌ Phone ${normalized} already exists (role: ${existing.role}). Use set-password to change credentials.`);
            process.exit(1);
        }
    } else {
        const hashed = await bcrypt.hash(password, 10);
        await User.create({
            firstName: first,
            fatherName: father,
            phone: normalized,
            password: hashed,
            role: 'ADMIN',
            isActive: true,
            phoneVerified: true,
        });
        console.log(`✅ Admin created: ${normalized} (${first} ${father})`);
    }
}

async function deleteAdmin() {
    const phone = arg('--phone');
    if (!phone) { console.error('Usage: delete --phone <phone>'); process.exit(1); }

    const normalized = normalizePhone(phone);
    const user = await User.findOne({ phone: normalized, role: 'ADMIN', deletedAt: null });
    if (!user) { console.error(`❌ No active admin found with phone ${normalized}`); process.exit(1); }

    const hard = process.argv.includes('--hard');
    if (hard) {
        await User.deleteOne({ _id: user._id });
        console.log(`🗑  Admin permanently deleted: ${normalized}`);
    } else {
        user.deletedAt = new Date();
        user.isActive = false;
        await user.save();
        console.log(`🗑  Admin soft-deleted: ${normalized} (use --hard for permanent removal)`);
    }
}

async function setPassword() {
    const phone    = arg('--phone');
    const password = arg('--password');
    if (!phone || !password) {
        console.error('Usage: set-password --phone <phone> --password <newpass>');
        process.exit(1);
    }
    if (password.length < 6) { 
        console.error('❌ Password must be at least 6 characters'); 
        process.exit(1); 
    }
    if (!/[a-zA-Z]/.test(password) || !/\d/.test(password)) {
        console.error('❌ Password must contain at least one letter and one number');
        process.exit(1);
    }

    const normalized = normalizePhone(phone);
    const user = await User.findOne({ phone: normalized, role: 'ADMIN', deletedAt: null });
    if (!user) { console.error(`❌ No active admin found with phone ${normalized}`); process.exit(1); }

    user.password = await bcrypt.hash(password, 10);
    await user.save();
    console.log(`✅ Password updated for admin: ${normalized}`);
}

async function setPhone() {
    const phone    = arg('--phone');
    const newPhone = arg('--new-phone');
    if (!phone || !newPhone) {
        console.error('Usage: set-phone --phone <current> --new-phone <new>');
        process.exit(1);
    }

    const normalized    = normalizePhone(phone);
    const newNormalized = normalizePhone(newPhone);

    const conflict = await User.findOne({ phone: newNormalized, deletedAt: null });
    if (conflict) { console.error(`❌ Phone ${newNormalized} is already in use`); process.exit(1); }

    const user = await User.findOne({ phone: normalized, role: 'ADMIN', deletedAt: null });
    if (!user) { console.error(`❌ No active admin found with phone ${normalized}`); process.exit(1); }

    user.phone = newNormalized;
    await user.save();
    console.log(`✅ Phone updated: ${normalized} → ${newNormalized}`);
}

async function list() {
    const admins = await User.find({ role: 'ADMIN' }).select('firstName fatherName phone isActive deletedAt createdAt').lean();
    if (admins.length === 0) { console.log('No admin accounts found.'); return; }
    console.log('\nAdmin accounts:');
    for (const a of admins) {
        const status = a.deletedAt ? '🗑  deleted' : a.isActive ? '✅ active' : '⚠️  inactive';
        console.log(`  ${status}  ${(a as any).firstName} ${(a as any).fatherName}  |  ${a.phone}  |  created ${new Date((a as any).createdAt).toLocaleDateString()}`);
    }
}

// ── Main ──────────────────────────────────────────────────────────────────────
const command = process.argv[2];
const commands: Record<string, () => Promise<void>> = {
    create,
    delete: deleteAdmin,
    'set-password': setPassword,
    'set-phone': setPhone,
    list,
};

if (!command || !commands[command]) {
    console.log(`
Admin Seed Script — commands:
  create       --phone --password --first --father
  delete       --phone  [--hard for permanent]
  set-password --phone --password
  set-phone    --phone --new-phone
  list
`);
    process.exit(0);
}

connect()
    .then(() => commands[command]())
    .catch(err => { console.error('❌ Error:', err.message); process.exit(1); })
    .finally(() => disconnect());
