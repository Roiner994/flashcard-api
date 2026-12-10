import { betterAuth } from 'better-auth';
import { bearer } from 'better-auth/plugins';
import { passwordHasher } from './password.js';

export function createAuth(env) {
  return betterAuth({
    database: env.DB,
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    basePath: '/api/auth',
    emailAndPassword: { enabled: true, autoSignIn: true, ...(env.PASSWORD_HASH === 'scrypt' ? {} : { password: passwordHasher(env) }) },
    ...(env.GOOGLE_CLIENT_ID ? { socialProviders: { google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET } } } : {}),
    session: { expiresIn: 604800, updateAge: 86400 },
    databaseHooks: { user: { create: { after: async (user) => {
      await env.DB.prepare('INSERT OR IGNORE INTO profiles (id, current_streak, longest_streak, streak_shields_count, full_name, avatar_url) VALUES (?,0,0,0,?,?)').bind(user.id, user.name || null, user.image || null).run();
    } } } },
    plugins: [bearer()],
    advanced: { database: { generateId: () => crypto.randomUUID() } },
    trustedOrigins: (env.APP_ORIGINS || '').split(',').map((origin) => origin.trim()).filter(Boolean),
  });
}
