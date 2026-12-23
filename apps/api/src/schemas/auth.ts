import { z } from 'zod';
import { API_KEY_SCOPES, MIN_PASSWORD_LENGTH } from '@hookrelay/core';

const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const signupSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    slug: z
      .string()
      .trim()
      .min(2)
      .max(48)
      .regex(slugPattern, 'slug must be lowercase alphanumerics separated by single dashes'),
    email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
    password: z.string().min(MIN_PASSWORD_LENGTH).max(200),
  })
  .strict();

export type SignupInput = z.infer<typeof signupSchema>;

export const loginSchema = z
  .object({
    email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
    password: z.string().min(1).max(200),
  })
  .strict();

export type LoginInput = z.infer<typeof loginSchema>;

export const createApiKeySchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    scopes: z
      .array(z.enum(API_KEY_SCOPES))
      .min(1)
      .max(API_KEY_SCOPES.length)
      .default(['events:write']),
    expiresInDays: z.number().int().min(1).max(365).optional(),
  })
  .strict();

export type CreateApiKeyInput = z.infer<typeof createApiKeySchema>;

export const createMemberSchema = z
  .object({
    email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
    password: z.string().min(MIN_PASSWORD_LENGTH).max(200),
    role: z.enum(['admin', 'member']).default('member'),
  })
  .strict();

export type CreateMemberInput = z.infer<typeof createMemberSchema>;

export const updateMemberRoleSchema = z
  .object({
    role: z.enum(['owner', 'admin', 'member']),
  })
  .strict();

export type UpdateMemberRoleInput = z.infer<typeof updateMemberRoleSchema>;
