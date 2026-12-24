/** AAD for a person's alerts-inbox password (`email_links.encrypted_password`); the backup re-encrypts with it. */
export const emailPasswordAad = (userId: string) => `email-link-password:${userId}`;
