import { describe, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({ chatbotController: { emit: vi.fn() } }));

import { BaileysStartupService } from '@api/integrations/channel/whatsapp/whatsapp.baileys.service';

const groupJid = '120363000000000001@g.us';
const sender = ['5511', '900000001'].join('') + '@s.whatsapp.net';
const quotedAuthor = ['5511', '900000002'].join('') + '@s.whatsapp.net';
const mentioned = ['5511', '900000003'].join('') + '@s.whatsapp.net';

function fakeService() {
  const service = Object.create(BaileysStartupService.prototype);
  Object.assign(service, { instance: { name: 'prepare-test' }, instanceId: 'instance-id' });
  return service;
}

const replyContext = {
  stanzaId: 'QUOTED1',
  participant: quotedAuthor,
  mentionedJid: [mentioned],
  quotedMessage: { extendedTextMessage: { text: 'original' } },
};

function prepare(message: Record<string, unknown>) {
  return fakeService().prepareMessage({
    key: { id: '3EB0AAAA', remoteJid: groupJid, participant: sender, fromMe: false },
    messageTimestamp: 1700000000,
    pushName: 'Sender',
    message,
  });
}

describe('BaileysStartupService.prepareMessage contextInfo', () => {
  it('keeps the quote and mentions of a text reply', () => {
    const raw = prepare({
      extendedTextMessage: { text: 'reply', contextInfo: replyContext },
      messageContextInfo: { deviceListMetadataVersion: 2 },
    });

    expect(raw.messageType).toBe('conversation');
    expect(raw.message.conversation).toBe('reply');
    expect(raw.contextInfo).toMatchObject({
      stanzaId: 'QUOTED1',
      participant: quotedAuthor,
      mentionedJid: [mentioned],
    });
    expect(raw.contextInfo.quotedMessage).toEqual({ conversation: 'original' });
  });

  it('keeps the quote and mentions of a text reply in a disappearing chat', () => {
    const raw = prepare({
      ephemeralMessage: {
        message: {
          extendedTextMessage: { text: 'reply', contextInfo: replyContext },
          messageContextInfo: { deviceListMetadataVersion: 2 },
        },
      },
    });

    expect(raw.messageType).toBe('conversation');
    expect(raw.message.ephemeralMessage).toBeUndefined();
    expect(raw.contextInfo).toMatchObject({
      stanzaId: 'QUOTED1',
      participant: quotedAuthor,
      mentionedJid: [mentioned],
    });
  });

  it('keeps the quote of a media reply', () => {
    const raw = prepare({
      imageMessage: { caption: 'photo', contextInfo: { stanzaId: 'QUOTED2', participant: quotedAuthor } },
    });

    expect(raw.messageType).toBe('imageMessage');
    expect(raw.contextInfo).toMatchObject({ stanzaId: 'QUOTED2', participant: quotedAuthor });
  });

  it('falls back to messageContextInfo when the content has no contextInfo', () => {
    const raw = prepare({ conversation: 'hi', messageContextInfo: { deviceListMetadataVersion: 2 } });

    expect(raw.messageType).toBe('conversation');
    expect(raw.contextInfo).toEqual({ deviceListMetadataVersion: 2 });
  });

  it('keeps the messageContextInfo that sits beside the ephemeralMessage envelope', () => {
    const raw = prepare({
      ephemeralMessage: { message: { conversation: 'vanishing' } },
      messageContextInfo: { messageSecret: new Uint8Array([7, 7, 7]) },
    });

    expect(raw.message.conversation).toBe('vanishing');
    expect(raw.message.messageContextInfo).toEqual({ messageSecret: new Uint8Array([7, 7, 7]) });
  });

  it('prefers the messageContextInfo inside the ephemeral message', () => {
    const raw = prepare({
      ephemeralMessage: {
        message: { conversation: 'vanishing', messageContextInfo: { messageSecret: new Uint8Array([1]) } },
      },
      messageContextInfo: { messageSecret: new Uint8Array([2]) },
    });

    expect(raw.message.messageContextInfo).toEqual({ messageSecret: new Uint8Array([1]) });
  });

  it('does not change the received message', () => {
    const message = { extendedTextMessage: { text: 'reply', contextInfo: replyContext } };

    prepare(message);

    expect(message.extendedTextMessage.contextInfo.quotedMessage).toEqual({
      extendedTextMessage: { text: 'original' },
    });
  });
});
