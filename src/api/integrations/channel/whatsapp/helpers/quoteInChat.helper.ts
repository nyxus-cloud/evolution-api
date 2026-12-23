import { isJidGroup, jidNormalizedUser, proto, WAMessage } from 'baileys';

type StoredKey = proto.IMessageKey & { remoteJidAlt?: string | null };

export function quoteInChat<T extends WAMessage>(quoted: T, destination: string): T {
  const key = quoted?.key as StoredKey | undefined;
  if (!key?.remoteJid || !destination || isJidGroup(destination)) return quoted;

  const chat = jidNormalizedUser(destination);
  if (!chat || jidNormalizedUser(key.remoteJid) === chat) return quoted;
  if (!key.remoteJidAlt || jidNormalizedUser(key.remoteJidAlt) !== chat) return quoted;

  return {
    ...quoted,
    participant: quoted.participant || key.participant || key.remoteJid,
    key: { ...key, remoteJid: destination },
  };
}
