import bcrypt from "bcryptjs";
import { prisma } from "../src/client.js";

async function main() {
  const username = process.env.SEED_ADMIN_USERNAME ?? "admin";
  const password = process.env.SEED_ADMIN_PASSWORD ?? "change-me";

  // deploy/docker-compose.yml runs this seed on EVERY `up` (so a fresh install needs no manual step)
  // and sets SEED_ADMIN_RESET_PASSWORD=false there: an existing admin then keeps whatever password
  // it has now. Unset/anything else = the original behaviour (resync to SEED_ADMIN_PASSWORD).
  //
  // A reset is also the documented lockout recovery (README Troubleshooting, ADR-0014): it sets the
  // password, re-activates the account, restores role ADMIN, removes its second factors (OTP, passkeys, recovery
  // codes, trusted browsers: a locked-out admin may have lost those too) and bumps sessionVersion, which logs that
  // account out everywhere. With SEED_ADMIN_RESET_PASSWORD=false none of this is touched. Set it back to false
  // afterwards in a deploy -- otherwise every `up` resets the password and logs the admin out again.
  const resetPassword = process.env.SEED_ADMIN_RESET_PASSWORD !== "false";

  // "change-me" (the .env.example value, and the fallback above) is a published password. In production it is
  // refused whenever this run would actually set it: for a new admin, or on a reset.
  const isPlaceholder = /^change-?me/i.test(password.trim());
  if (isPlaceholder && process.env.NODE_ENV === "production") {
    const exists = (await prisma.user.findUnique({ where: { username }, select: { id: true } })) !== null;
    if (!exists || resetPassword) {
      throw new Error(
        "Refusing to give the admin account the placeholder password from .env.example: set SEED_ADMIN_PASSWORD in .env",
      );
    }
  }

  const passwordHash = await bcrypt.hash(password, 12);

  // The factor rows go in the same transaction as the password: a half reset would leave an admin who knows the new
  // password but still faces the old second step.
  await prisma.$transaction(async (tx) => {
    const existing = resetPassword ? await tx.user.findUnique({ where: { username }, select: { id: true } }) : null;
    if (existing) {
      await tx.passkey.deleteMany({ where: { userId: existing.id } });
      await tx.recoveryCode.deleteMany({ where: { userId: existing.id } });
      await tx.trustedDevice.deleteMany({ where: { userId: existing.id } });
    }
    await tx.user.upsert({
      where: { username },
      update: resetPassword
        ? {
            passwordHash,
            role: "ADMIN",
            isActive: true,
            totpSecretEnc: null,
            totpEnabledAt: null,
            totpLastStep: null,
            sessionVersion: { increment: 1 },
          }
        : {},
      create: {
        username,
        passwordHash,
        role: "ADMIN",
      },
    });
  });

  await prisma.category.upsert({
    where: { name: "ALL" },
    update: {},
    create: { name: "ALL" },
  });

  await prisma.separationRule.upsert({
    where: { id: "global" },
    update: {},
    create: {
      id: "global",
      scope: "GLOBAL",
      artistSeparationMinutes: 60,
      albumSeparationMinutes: 90,
      songSeparationMinutes: 120,
    },
  });

  // The one required fallback wheel -- fills any time no other active wheel's slot
  // matches. Can be edited (steps only, see clockWheels.routes.ts) but never deleted,
  // so it's seeded once here rather than created through the API.
  await prisma.clockWheel.upsert({
    where: { id: "default" },
    update: {},
    create: {
      id: "default",
      name: "Default",
      isActive: true,
      isDefault: true,
    },
  });

  console.log(`Seeded admin user "${username}", "ALL" category, global separation rule, and default clock wheel.`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
