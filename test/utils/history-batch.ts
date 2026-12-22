import {
  countReason,
  CountsByReason,
  missingMessageColumns,
  topLevelMessageKeys,
} from '@api/integrations/channel/whatsapp/helpers/messagePersistence.helper';
import { getContentType, getDevice, WAMessage } from 'baileys';

export const SECRET = 'confidential-message-body';

const contactJid = ['5511', '999999999'].join('') + '@s.whatsapp.net';
const receiverJid = ['5511', '888888888'].join('') + '@s.whatsapp.net';
const groupJid = '120363000000000000@g.us';

export const textMessage = (id: string, text = `hello ${id}`): WAMessage => ({
  key: { id, remoteJid: contactJid, fromMe: false },
  message: { conversation: text },
  messageTimestamp: 1763300000,
});

export const historyNotice = (id: string): WAMessage =>
  ({
    key: { id, remoteJid: contactJid, fromMe: true },
    message: {
      messageHistoryNotice: { messageHistoryMetadata: { historyReceivers: [receiverJid] } },
      messageContextInfo: {},
    },
    messageTimestamp: 1763300001,
  }) as WAMessage;

export const senderKeyOnly = (id: string): WAMessage =>
  ({
    key: { id, remoteJid: groupJid, fromMe: false },
    message: { senderKeyDistributionMessage: { groupId: groupJid }, messageContextInfo: {} },
    messageTimestamp: 1763300002,
  }) as WAMessage;

export const prepareRow = (message: WAMessage, instanceId: string) => ({
  key: { ...message.key },
  pushName: 'Someone',
  message: { ...message.message },
  messageType: getContentType(message.message),
  messageTimestamp: message.messageTimestamp as number,
  source: getDevice(message.key.id),
  instanceId,
  status: 'DELIVERY_ACK',
});

export const historyBatch = () => [
  textMessage('A1'),
  textMessage('A2'),
  historyNotice('N1'),
  textMessage('A3'),
  senderKeyOnly('S1'),
  textMessage('A4'),
];

export const selectStorable = (instanceId: string, messages: WAMessage[] = historyBatch()) => {
  const skipped: CountsByReason = {};
  const rows: ReturnType<typeof prepareRow>[] = [];

  for (const message of messages) {
    const row = prepareRow(message, instanceId);
    const missing = missingMessageColumns(row);

    if (missing.length > 0) {
      countReason(skipped, `${missing.join(',')} missing [${topLevelMessageKeys(message.message)}]`);
      continue;
    }

    rows.push(row);
  }

  return { rows, skipped };
};
