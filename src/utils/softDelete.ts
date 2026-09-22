/**
 * The update that soft-deletes a user and frees what they held uniquely.
 *
 * phone, licenseNumber (TIN) and telegramId all carry unique indexes, so a
 * soft-deleted row kept blocking the same person from registering again ("phone
 * already registered"), and Telegram login kept finding the deleted row. The
 * phone is required, so it becomes a placeholder that can never match a real
 * number; the other two are removed. Originals move to deleted* fields.
 */
export const softDeleteUpdate = (
    user: { _id: unknown; phone?: string; licenseNumber?: string; telegramId?: string },
    deletedBy: unknown,
    extra: Record<string, unknown> = {}
) => ({
    $set: {
        isActive: false,
        deletedAt: new Date(),
        deletedBy,
        phone: `deleted:${String(user._id)}`,
        ...(user.phone && !user.phone.startsWith('deleted:') && { deletedPhone: user.phone }),
        ...(user.licenseNumber && { deletedLicenseNumber: user.licenseNumber }),
        ...(user.telegramId && { deletedTelegramId: user.telegramId }),
        ...extra,
    },
    $unset: { licenseNumber: 1, telegramId: 1 },
});
