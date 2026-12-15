jest.useFakeTimers();

jest.mock('nodemailer', () => ({
  createTransport: jest.fn(),
}));

const nodemailer = require('nodemailer');
const smtpAdapter = require('../../src/services/communication/adapters/email-smtp');

const config = {
  host: 'smtp.example.com',
  port: 587,
  username: 'sender@example.com',
  password: 'secret',
  fromEmail: 'sender@example.com',
};

describe('SMTP email adapter recipient headers', () => {
  let transporter;

  beforeEach(() => {
    transporter = {
      sendMail: jest.fn().mockResolvedValue({
        messageId: '<test@example.com>',
        accepted: ['to@example.com'],
        rejected: [],
        response: '250 OK',
      }),
    };
    nodemailer.createTransport.mockReturnValue(transporter);
  });

  afterEach(() => {
    smtpAdapter.clearCache();
    nodemailer.createTransport.mockClear();
    jest.clearAllTimers();
  });

  test('forwards to, cc, bcc, replyTo, and attachments together', async () => {
    await smtpAdapter.send(
      {
        to: ['to.one@example.com', 'to.two@example.com'],
        cc: ['cc.one@example.com', 'cc.two@example.com'],
        bcc: 'bcc@example.com',
        replyTo: ['replies@example.com'],
        subject: 'Recipient header test',
        html: '<p>Hello</p>',
        attachments: [{
          filename: 'report.pdf',
          content: 'ZmFrZQ==',
          encoding: 'base64',
          contentType: 'application/pdf',
        }],
      },
      config
    );

    expect(transporter.sendMail).toHaveBeenCalledWith({
      from: 'sender@example.com',
      to: 'to.one@example.com, to.two@example.com',
      cc: 'cc.one@example.com, cc.two@example.com',
      bcc: 'bcc@example.com',
      replyTo: 'replies@example.com',
      subject: 'Recipient header test',
      text: undefined,
      html: '<p>Hello</p>',
      attachments: [{
        filename: 'report.pdf',
        content: 'ZmFrZQ==',
        encoding: 'base64',
        contentType: 'application/pdf',
      }],
    });
  });

  test('omits optional recipient headers when they are absent', async () => {
    await smtpAdapter.send(
      {
        to: 'to@example.com',
        subject: 'To only',
        text: 'Hello',
      },
      config
    );

    const mailOptions = transporter.sendMail.mock.calls[0][0];
    expect(mailOptions.to).toBe('to@example.com');
    expect(mailOptions.cc).toBeUndefined();
    expect(mailOptions.bcc).toBeUndefined();
    expect(mailOptions.replyTo).toBeUndefined();
  });

  test('rejects an empty to list', async () => {
    await expect(
      smtpAdapter.send({ to: [], subject: 'Missing recipient' }, config)
    ).rejects.toThrow('Email recipient (to) is required');
    expect(transporter.sendMail).not.toHaveBeenCalled();
  });

  test('keeps the configured sender authoritative', async () => {
    await smtpAdapter.send(
      {
        from: 'unconfigured@example.com',
        to: 'to@example.com',
        subject: 'Sender test',
        text: 'Hello',
      },
      config
    );

    expect(transporter.sendMail.mock.calls[0][0].from).toBe('sender@example.com');
  });
});
