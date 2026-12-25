import { z } from "zod";
import {
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
} from "../services/password.service.js";

const email = z.string().trim().toLowerCase().pipe(z.email().max(255));

const username = z
  .string()
  .trim()
  .min(3)
  .max(30)
  .regex(
    /^[a-zA-Z0-9_]+$/,
    "Only letters, numbers and underscores are allowed",
  );

const displayName = z.string().trim().min(1).max(100);

/** `.strict()` rejects unknown keys instead of silently ignoring them. */
export const registerSchema = z
  .object({
    email,
    username,
    displayName,
    // Length only; strength is judged by PasswordService.
    password: z.string().min(MIN_PASSWORD_LENGTH).max(MAX_PASSWORD_LENGTH),
  })
  .strict();

export const loginSchema = z
  .object({
    email,
    // No minimum here: do not reveal the policy to someone guessing.
    password: z.string().min(1).max(MAX_PASSWORD_LENGTH),
  })
  .strict();

export const sessionIdParamsSchema = z.object({ sessionId: z.uuid() }).strict();

export const forgotPasswordSchema = z.object({ email }).strict();

export const resetPasswordSchema = z
  .object({
    token: z.string().min(20).max(128),
    // Length only; strength is judged by PasswordService.
    newPassword: z.string().min(MIN_PASSWORD_LENGTH).max(MAX_PASSWORD_LENGTH),
  })
  .strict();

export const verifyEmailSchema = z
  .object({ token: z.string().min(20).max(128) })
  .strict();

export type RegisterBody = z.infer<typeof registerSchema>;
export type LoginBody = z.infer<typeof loginSchema>;
export type ForgotPasswordBody = z.infer<typeof forgotPasswordSchema>;
export type ResetPasswordBody = z.infer<typeof resetPasswordSchema>;
export type VerifyEmailBody = z.infer<typeof verifyEmailSchema>;
