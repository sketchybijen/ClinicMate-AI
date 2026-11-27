import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * AES-256-GCM encryption for secrets stored in the database (WhatsApp access tokens).
 *
 * Format: "v1:<iv>:<authTag>:<ciphertext>" with each part base64. The version prefix
 * lets us rotate keys or algorithms later. GCM authenticates the data, so tampering
 * with a stored value makes decryption throw instead of returning garbage.
 */
const VERSION = "v1";

function keyFrom(base64Key: string | undefined): Buffer {
  if (!base64Key) throw new Error("WHATSAPP_TOKEN_ENCRYPTION_KEY is not set");
  const key = Buffer.from(base64Key, "base64");
  if (key.length !== 32) {
    throw new Error("WHATSAPP_TOKEN_ENCRYPTION_KEY must be 32 bytes, base64 encoded");
  }
  return key;
}

export function encryptSecret(plaintext: string, base64Key = process.env.WHATSAPP_TOKEN_ENCRYPTION_KEY): string {
  const key = keyFrom(base64Key);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString("base64"), tag.toString("base64"), ciphertext.toString("base64")].join(":");
}

export function decryptSecret(payload: string, base64Key = process.env.WHATSAPP_TOKEN_ENCRYPTION_KEY): string {
  const [version, iv, tag, ciphertext] = payload.split(":");
  if (version !== VERSION || !iv || !tag || !ciphertext) throw new Error("Unsupported encrypted value format");
  const decipher = createDecipheriv("aes-256-gcm", keyFrom(base64Key), Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64")), decipher.final()]).toString("utf8");
}
