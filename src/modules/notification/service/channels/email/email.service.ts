import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';
import { NotificationType } from '@prisma/client-notification';
import { EmailTemplateService } from './email-template.service.js';

export type MailDriver = 'smtp' | 'resend' | 'brevo' | 'sendgrid' | 'console';

@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);
  private transporter: nodemailer.Transporter | null = null;
  private readonly driver: MailDriver;

  constructor(
    private readonly config: ConfigService,
    private readonly templateService: EmailTemplateService,
  ) {
    this.driver = (
      this.config.get<string>('MAIL_DRIVER') || 'smtp'
    ).toLowerCase() as MailDriver;
    this.initializeTransporter();
  }

  private initializeTransporter(): void {
    const apiKey =
      this.config.get<string>('RESEND_API_KEY') ||
      this.config.get<string>('BREVO_API_KEY') ||
      this.config.get<string>('SENDGRID_API_KEY');
    if (
      this.driver === 'console' ||
      (!apiKey && !this.config.get<string>('SMTP_HOST'))
    )
      return;
    const host =
      this.driver === 'resend'
        ? 'smtp.resend.com'
        : this.driver === 'brevo'
          ? 'smtp-relay.brevo.com'
          : this.driver === 'sendgrid'
            ? 'smtp.sendgrid.net'
            : this.config.get<string>('SMTP_HOST');
    if (!host) return;
    this.transporter = nodemailer.createTransport({
      host,
      port: this.config.get<number>(
        'SMTP_PORT',
        this.driver === 'resend' ? 465 : 587,
      ),
      secure: this.driver === 'resend',
      auth: {
        user:
          this.driver === 'sendgrid'
            ? 'apikey'
            : this.config.get<string>('SMTP_USER') || this.driver,
        pass: apiKey || this.config.get<string>('SMTP_PASS'),
      },
    });
  }

  async send(options: {
    to: string;
    subject: string;
    html: string;
    from?: string;
  }): Promise<{ messageId: string }> {
    const from =
      options.from ||
      this.config.get<string>('EMAIL_FROM') ||
      'no-reply@larisin.com';
    if (!this.transporter || this.driver === 'console') {
      this.logger.log(
        `[CONSOLE EMAIL] To: ${options.to} | From: ${from} | Subject: "${options.subject}"`,
      );
      return { messageId: `console-${Date.now()}` };
    }
    const info = await this.transporter.sendMail({
      from,
      to: options.to,
      subject: options.subject,
      html: options.html,
    });
    return { messageId: info.messageId };
  }

  async sendWithTemplate(options: {
    to: string;
    type: NotificationType;
    data: Record<string, any>;
  }): Promise<{ messageId: string }> {
    const rendered = await this.templateService.render(
      options.type,
      options.data,
    );
    return this.send({
      to: options.to,
      subject: rendered.subject,
      html: rendered.html,
    });
  }
}
