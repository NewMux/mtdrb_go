/** Hands a message to WhatsApp or the phone's own Messages, addressed and ready to send. */

import { Linking, Platform } from 'react-native';

import { latinDigits } from '@/ui/format';

/** Digits only, keeping a leading plus — the form wa.me and sms: both accept. */
function normalisePhone(phone: string): string {
  const trimmed = latinDigits(phone.trim());
  return (trimmed.startsWith('+') ? '+' : '') + trimmed.replace(/\D/g, '');
}

export async function sendMessage(channel: 'whatsapp' | 'sms', phone: string | null, text: string): Promise<boolean> {
  const number = phone ? normalisePhone(phone) : '';
  const url = channel === 'whatsapp'
    ? `https://wa.me/${number.replace('+', '')}?text=${encodeURIComponent(text)}`
    : `sms:${number}${Platform.OS === 'ios' ? '&' : '?'}body=${encodeURIComponent(text)}`;
  try {
    await Linking.openURL(url);
    return true;
  } catch {
    return false;
  }
}
