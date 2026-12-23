import { quoteInChat } from '@api/integrations/channel/whatsapp/helpers/quoteInChat.helper';
import { describe, expect, it } from 'vitest';

const contact = ['5511', '900000001'].join('') + '@s.whatsapp.net';
const contactLid = '100000000000001@lid';
const group = '120363000000000001@g.us';
const memberLid = '100000000000002@lid';

function stored(key: Record<string, unknown>, participant?: string): any {
  return { key: { id: 'QUOTED1', fromMe: false, ...key }, participant, message: { conversation: 'original' } };
}

describe('quoteInChat', () => {
  it('moves a LID-stored quote into the phone-number chat it is sent to', () => {
    const quoted = stored({ remoteJid: contactLid, remoteJidAlt: contact, addressingMode: 'lid', participant: '' }, '');

    const result = quoteInChat(quoted, contact);

    expect(result.key).toMatchObject({ id: 'QUOTED1', remoteJid: contact, remoteJidAlt: contact });
    expect(result.participant).toBe(contactLid);
    expect(result.message).toBe(quoted.message);
    expect(quoted.key.remoteJid).toBe(contactLid);
  });

  it('moves a phone-number-stored quote into the LID chat it is sent to', () => {
    const quoted = stored({ remoteJid: contact, remoteJidAlt: contactLid });

    const result = quoteInChat(quoted, contactLid);

    expect(result.key.remoteJid).toBe(contactLid);
    expect(result.participant).toBe(contact);
  });

  it('keeps a quote already stored in the chat it is sent to', () => {
    const quoted = stored({ remoteJid: contact });

    expect(quoteInChat(quoted, contact)).toBe(quoted);
  });

  it('keeps a quote sent to a group', () => {
    const quoted = stored({ remoteJid: group, participant: memberLid, remoteJidAlt: group });

    expect(quoteInChat(quoted, group)).toBe(quoted);
  });

  it('never moves a quote into a group chat', () => {
    const quoted = stored({ remoteJid: memberLid, remoteJidAlt: group });

    expect(quoteInChat(quoted, group)).toBe(quoted);
  });

  it('keeps the group of a group message quoted in a private reply', () => {
    const quoted = stored({ remoteJid: group, participant: memberLid, participantAlt: contact });

    const result = quoteInChat(quoted, contact);

    expect(result).toBe(quoted);
    expect(result.key.remoteJid).toBe(group);
  });

  it('keeps a quote from another addressing when its remoteJidAlt is missing', () => {
    const quoted = stored({ remoteJid: contactLid, addressingMode: 'lid' });

    expect(quoteInChat(quoted, contact)).toBe(quoted);
  });

  it('keeps a quote whose remoteJidAlt is another contact', () => {
    const quoted = stored({ remoteJid: contactLid, remoteJidAlt: ['5511', '900000009'].join('') + '@s.whatsapp.net' });

    expect(quoteInChat(quoted, contact)).toBe(quoted);
  });

  it('keeps the stored participant of a moved quote', () => {
    const quoted = stored({ remoteJid: contactLid, remoteJidAlt: contact, participant: memberLid });

    expect(quoteInChat(quoted, contact).participant).toBe(memberLid);
  });
});
