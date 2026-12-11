import { Resend } from "resend";
import { createServer } from "@/lib/supabase-server";
import { getRuntimeSecurityPolicy } from "@/lib/runtimeMode";

const resendApiKey = process.env.RESEND_API_KEY;
const emailFrom = process.env.EMAIL_FROM || "Sahayata <noreply@sahayata.com>";

const getDefaultAppUrl = () => {
  return (
    process.env.NEXT_PUBLIC_APP_URL ||
    (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : "http://localhost:3000")
  );
};

let resendInstance = null;
if (
  resendApiKey &&
  resendApiKey !== "placeholder" &&
  !resendApiKey.startsWith("re_your_api_key")
) {
  resendInstance = new Resend(resendApiKey);
} else {
  console.warn(
    "⚠️ Resend: RESEND_API_KEY is missing or placeholder. Transactional email service running in Mock mode."
  );
}

export function isEmailMockMode() {
  const policy = getRuntimeSecurityPolicy();
  return (
    policy.forceMockEmail ||
    process.env.NODE_ENV === "test" ||
    process.env.EMAIL_MOCK_MODE === "true" ||
    !resendInstance
  );
}

export function escapeHtml(value = "") {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Check user notification preferences before sending email.
 */
async function checkEmailPreference(email, preferenceKey, supabaseClient = null) {
  if (process.env.NODE_ENV === "test" || process.env.EMAIL_MOCK_MODE === "true") {
    return true;
  }

  try {
    const supabase = supabaseClient || (await createServer());
    const { data, error } = await supabase
      .from("profiles")
      .select(preferenceKey)
      .eq("email", email)
      .maybeSingle();

    if (error) {
      console.error(`[email] Error checking preference for ${email}:`, error);
      return true;
    }

    if (data && data[preferenceKey] === false) {
      return false;
    }
    return true;
  } catch (err) {
    console.error(`[email] Exception checking preference for ${email}:`, err);
    return true;
  }
}

/**
 * Reusable HTML template builder incorporating Fundora's dark forest-green branding.
 */
function getBaseEmailHtml({ title, bodyHtml, ctaText, ctaUrl }) {
  return `
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>${escapeHtml(title)}</title>
        <style>
          body {
            background-color: #040D09;
            color: #E2E8F0;
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
            margin: 0;
            padding: 0;
            -webkit-text-size-adjust: 100%;
            -ms-text-size-adjust: 100%;
          }
          .wrapper {
            background-color: #040D09;
            padding: 40px 20px;
          }
          .container {
            background-color: #0A1C16;
            border: 1px solid rgba(212, 185, 147, 0.15);
            border-radius: 16px;
            max-width: 580px;
            margin: 0 auto;
            overflow: hidden;
            box-shadow: 0 10px 30px rgba(0,0,0,0.5);
          }
          .header {
            border-bottom: 1px solid rgba(255,255,255,0.06);
            padding: 24px;
            text-align: center;
          }
          .logo-badge {
            background-color: #C4A054;
            color: #060C0A;
            display: inline-block;
            font-weight: 900;
            font-size: 20px;
            width: 36px;
            height: 36px;
            line-height: 36px;
            border-radius: 8px;
            text-align: center;
          }
          .brand-name {
            color: #FFFFFF;
            font-size: 18px;
            font-weight: 800;
            letter-spacing: 0.15em;
            margin-left: 10px;
            vertical-align: middle;
          }
          .content {
            padding: 32px 24px;
          }
          .title {
            color: #C4A054;
            font-size: 22px;
            font-weight: 800;
            margin-top: 0;
            margin-bottom: 20px;
            text-align: center;
          }
          .text {
            color: #B2C0B9;
            font-size: 15px;
            line-height: 1.6;
            margin-bottom: 24px;
          }
          .cta-container {
            text-align: center;
            margin: 30px 0;
          }
          .cta-button {
            background-color: #C4A054;
            border: none;
            border-radius: 8px;
            color: #040D09 !important;
            display: inline-block;
            font-size: 13px;
            font-weight: 800;
            letter-spacing: 0.05em;
            padding: 14px 28px;
            text-decoration: none;
            text-transform: uppercase;
          }
          .footer {
            background-color: rgba(0,0,0,0.2);
            border-top: 1px solid rgba(255,255,255,0.04);
            color: #8A9690;
            font-size: 11px;
            line-height: 1.5;
            padding: 24px;
            text-align: center;
          }
          .footer a {
            color: #C4A054;
            text-decoration: none;
          }
        </style>
      </head>
      <body>
        <div class="wrapper">
          <div class="container">
            <div class="header">
              <span class="logo-badge">S</span>
              <span class="brand-name">SAHAYATA</span>
            </div>
            <div class="content">
              <h2 class="title">${escapeHtml(title)}</h2>
              <div class="text">
                ${bodyHtml}
              </div>
              ${
                ctaText && ctaUrl
                  ? `<div class="cta-container"><a href="${escapeHtml(ctaUrl)}" class="cta-button">${escapeHtml(ctaText)}</a></div>`
                  : ""
              }
            </div>
            <div class="footer">
              <p>Sahayata digital philanthropy platform — transparent giving & allocation tracking.</p>
              <p>This message was sent to you as part of your transactional receipts.</p>
              <p>&copy; 2026 Sahayata. All rights reserved.</p>
            </div>
          </div>
        </div>
      </body>
    </html>
  `;
}

/**
 * Underlying helper function to dispatch emails via Resend or mock in test/dev.
 */
async function sendEmail({ to, subject, html, senderOverride = null }) {
  if (!to || typeof to !== "string") {
    return { success: false, error: "Recipient email is required", mode: "skipped" };
  }

  if (senderOverride) {
    return senderOverride({ from: emailFrom, to, subject, html });
  }

  if (!isEmailMockMode() && resendInstance) {
    try {
      const data = await resendInstance.emails.send({
        from: emailFrom,
        to,
        subject,
        html,
      });
      return { success: true, id: data?.id || data?.data?.id || "sent", mode: "live" };
    } catch (error) {
      console.error("❌ Resend: Error sending email:", error);
      return { success: false, error: error.message, mode: "live" };
    }
  }

  console.log("==========================================");
  console.log("📧 MOCK EMAIL DISPATCH");
  console.log(`From:    ${emailFrom}`);
  console.log(`To:      ${to}`);
  console.log(`Subject: ${subject}`);
  console.log("------------------------------------------");
  const cleanText = html
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .substring(0, 300);
  console.log(`Body (Preview): ${cleanText}...`);
  console.log("==========================================");

  return {
    success: true,
    id: `mock-email-${Math.random().toString(36).substring(2, 11)}`,
    mode: "mock",
  };
}

/**
 * Sends a generic system update or notification email.
 */
export async function sendSystemUpdateEmail(
  to,
  { userName, updateTitle, updateDetails, actionUrl, preferenceKey = "pref_system_updates", rawHtml = false },
  options = {}
) {
  const shouldSend = await checkEmailPreference(to, preferenceKey, options.supabaseClient);
  if (!shouldSend) {
    console.log(`✉️ Skipped email to ${to} (Opted out of ${preferenceKey})`);
    return { success: true, id: "opted-out", mode: "skipped" };
  }

  const safeName = escapeHtml(userName || "Valued Philanthropist");
  const safeTitle = escapeHtml(updateTitle);
  const safeDetails = rawHtml ? updateDetails : escapeHtml(updateDetails);

  const subject = `[Sahayata] ${updateTitle}`;
  const bodyHtml = `
    <p>Hello ${safeName},</p>
    <div style="background-color: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.06); border-radius: 8px; padding: 16px; margin: 16px 0;">
      <strong style="color: #FFFFFF; display: block; margin-bottom: 8px;">${safeTitle}</strong>
      <span style="font-size: 13.5px; color: #B2C0B9;">${safeDetails}</span>
    </div>
    <p>Visit your account dashboard anytime to review your verified payments, allocation preferences, and settlement tracking.</p>
  `;

  const html = getBaseEmailHtml({
    title: updateTitle,
    bodyHtml,
    ctaText: actionUrl ? "View Dashboard" : null,
    ctaUrl: actionUrl,
  });

  return sendEmail({ to, subject, html, senderOverride: options.senderOverride });
}

export async function sendRegistrationEmail(to, { userName }, options = {}) {
  const timestamp = new Date().toLocaleString("en-US", { timeZone: "UTC" }) + " UTC";
  return sendSystemUpdateEmail(
    to,
    {
      userName,
      updateTitle: "Welcome to Sahayata",
      updateDetails: `Your donor account was registered on ${timestamp}. Choose a membership plan or make a one-time contribution, configure your charity allocation preferences, and track verified receipts in your dashboard.`,
      actionUrl: `${getDefaultAppUrl()}/dashboard`,
      rawHtml: false,
    },
    options
  );
}

export async function sendSubscriptionConfirmationEmail(to, { userName, planName, amount }, options = {}) {
  const timestamp = new Date().toLocaleString("en-US", { timeZone: "UTC" }) + " UTC";
  const amountLine = amount ? ` Amount: ₹${Number(amount).toLocaleString("en-IN")}.` : "";
  return sendSystemUpdateEmail(
    to,
    {
      userName,
      updateTitle: "Subscription Confirmed",
      updateDetails: `Your ${planName || "Giving"} membership was activated on ${timestamp}.${amountLine} Visit your Charities tab to configure your allocation percentages.`,
      actionUrl: `${getDefaultAppUrl()}/dashboard/subscription`,
      rawHtml: false,
    },
    options
  );
}

export async function sendPaymentSucceededEmail(to, { userName, amount, paymentType = "subscription", invoiceId }, options = {}) {
  const formattedAmount = `₹${Number(amount || 0).toLocaleString("en-IN")}`;
  const label = paymentType === "one_time_donation" ? "one-time donation" : "subscription payment";
  const invoiceNote = invoiceId ? ` Reference: ${invoiceId}.` : "";
  return sendSystemUpdateEmail(
    to,
    {
      userName,
      updateTitle: "Payment Receipt Confirmed",
      updateDetails: `We received your verified ${label} of ${formattedAmount}.${invoiceNote} Your receipt is available in Billing & History.`,
      actionUrl: `${getDefaultAppUrl()}/dashboard/billing`,
      rawHtml: false,
    },
    options
  );
}

export async function sendPaymentFailedEmail(to, { userName, amount, invoiceId }, options = {}) {
  const formattedAmount = `₹${Number(amount || 0).toLocaleString("en-IN")}`;
  const invoiceNote = invoiceId ? ` Reference: ${invoiceId}.` : "";
  return sendSystemUpdateEmail(
    to,
    {
      userName,
      updateTitle: "Payment Failed — Action Required",
      updateDetails: `Your payment of ${formattedAmount} could not be processed.${invoiceNote} Please update your payment method in the Subscription portal to keep your membership active.`,
      actionUrl: `${getDefaultAppUrl()}/dashboard/subscription`,
      rawHtml: false,
    },
    options
  );
}

export async function sendPaymentRefundedEmail(to, { userName, amount, paymentId }, options = {}) {
  const formattedAmount = `₹${Number(amount || 0).toLocaleString("en-IN")}`;
  return sendSystemUpdateEmail(
    to,
    {
      userName,
      updateTitle: "Payment Refunded",
      updateDetails: `A refund of ${formattedAmount} (ref: ${paymentId || "N/A"}) has been recorded for your account. Any pending charity distribution linked to this payment has been cancelled.`,
      actionUrl: `${getDefaultAppUrl()}/dashboard/billing`,
      rawHtml: false,
    },
    options
  );
}

export async function sendSubscriptionCancelledEmail(to, { userName, renewalDate }, options = {}) {
  const endDateText = renewalDate
    ? ` Your current billing period remains active until ${new Date(renewalDate).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}.`
    : "";
  return sendSystemUpdateEmail(
    to,
    {
      userName,
      updateTitle: "Subscription Cancelled",
      updateDetails: `Your recurring giving subscription has been cancelled.${endDateText} You can reactivate anytime from your Subscription dashboard.`,
      actionUrl: `${getDefaultAppUrl()}/dashboard/subscription`,
      rawHtml: false,
    },
    options
  );
}

export async function sendSubscriptionReactivatedEmail(to, { userName, planName }, options = {}) {
  return sendSystemUpdateEmail(
    to,
    {
      userName,
      updateTitle: "Subscription Reactivated",
      updateDetails: `Your ${planName || "Giving"} subscription has been reactivated and scheduled for automatic renewal.`,
      actionUrl: `${getDefaultAppUrl()}/dashboard/subscription`,
      rawHtml: false,
    },
    options
  );
}

export async function sendAllocationUpdatedEmail(to, { userName, allocationsSummary }, options = {}) {
  return sendSystemUpdateEmail(
    to,
    {
      userName,
      updateTitle: "Charity Allocation Preferences Updated",
      updateDetails: `Your planned charity allocation preferences have been updated: ${allocationsSummary || "Saved in dashboard"}. Note: allocations guide future fund distribution and are tracked separately from completed charity settlements.`,
      actionUrl: `${getDefaultAppUrl()}/dashboard/charity`,
      preferenceKey: "pref_charity_updates",
      rawHtml: false,
    },
    options
  );
}
