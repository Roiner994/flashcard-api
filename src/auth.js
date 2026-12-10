import { betterAuth } from 'better-auth';
import { bearer } from 'better-auth/plugins';

export function createAuth(env) {
  return betterAuth({
    database: env.DB,
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    basePath: '/api/auth',
    emailAndPassword: { enabled: true, autoSignIn: true },
    session: { expiresIn: 604800, updateAge: 86400 },
    plugins: [bearer()],
    advanced: { database: { generateId: () => crypto.randomUUID() } },
    trustedOrigins: env.APP_ORIGINS.split(','),
  });
}
