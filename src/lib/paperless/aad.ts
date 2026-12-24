/** AAD for a person's Paperless API token (`paperless_links.encrypted_token`); the backup re-encrypts with it. */
export const paperlessTokenAad = (userId: string) => `paperless-token:${userId}`;
