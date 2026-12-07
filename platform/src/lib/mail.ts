import nodemailer from 'nodemailer';
import type { Config } from '../config.js';

export interface Mail {
  to: string;
  subject: string;
  text: string;
}
export interface Mailer {
  send(m: Mail): Promise<void>;
  /** Only populated by the memory driver (tests). */
  outbox: Mail[];
}

export function createMailer(cfg: Config, log: (m: string) => void = console.log): Mailer {
  const outbox: Mail[] = [];
  if (cfg.MAIL_DRIVER === 'smtp') {
    if (!cfg.SMTP_URL) throw new Error('SMTP_URL required for MAIL_DRIVER=smtp');
    const t = nodemailer.createTransport(cfg.SMTP_URL);
    return { outbox, send: async (m) => void (await t.sendMail({ from: cfg.MAIL_FROM, ...m })) };
  }
  if (cfg.MAIL_DRIVER === 'memory') return { outbox, send: async (m) => void outbox.push(m) };
  return { outbox, send: async (m) => log(`[mail] to=${m.to} subject=${m.subject}\n${m.text}`) };
}
