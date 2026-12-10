import { NextResponse } from "next/server";
import {
  sendRegistrationEmail,
  sendSubscriptionConfirmationEmail,
  sendPaymentSucceededEmail,
  sendPaymentFailedEmail,
  sendSubscriptionCancelledEmail,
  sendSubscriptionReactivatedEmail,
  sendAllocationUpdatedEmail,
} from "@/lib/email";

export const dynamic = "force-dynamic";

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function POST(req) {
  try {
    const body = await req.json().catch(() => ({}));
    const { eventType, email, userName, details } = body;

    if (!email || typeof email !== "string" || !EMAIL_REGEX.test(email.trim())) {
      return NextResponse.json({ error: "A valid email address is required" }, { status: 400 });
    }

    const cleanEmail = email.trim();
    const cleanName = typeof userName === "string" ? userName.trim().slice(0, 120) : "Member";
    let emailResult;

    switch (eventType) {
      case "registration":
        emailResult = await sendRegistrationEmail(cleanEmail, { userName: cleanName });
        break;
      case "purchase":
        emailResult = await sendSubscriptionConfirmationEmail(cleanEmail, {
          userName: cleanName,
          planName: details?.planName || "Giving Plan",
          amount: details?.amount,
        });
        break;
      case "payment_succeeded":
        emailResult = await sendPaymentSucceededEmail(cleanEmail, {
          userName: cleanName,
          amount: details?.amount || 0,
          paymentType: details?.paymentType || "subscription",
          invoiceId: details?.invoiceId,
        });
        break;
      case "payment_failed":
        emailResult = await sendPaymentFailedEmail(cleanEmail, {
          userName: cleanName,
          amount: details?.amount || 0,
          invoiceId: details?.invoiceId,
        });
        break;
      case "cancel":
        emailResult = await sendSubscriptionCancelledEmail(cleanEmail, {
          userName: cleanName,
          renewalDate: details?.renewalDate,
        });
        break;
      case "reactivate":
        emailResult = await sendSubscriptionReactivatedEmail(cleanEmail, {
          userName: cleanName,
          planName: details?.planName,
        });
        break;
      case "allocation_updated":
        emailResult = await sendAllocationUpdatedEmail(cleanEmail, {
          userName: cleanName,
          allocationsSummary: details?.allocationsSummary,
        });
        break;
      default:
        return NextResponse.json({ error: `Unsupported eventType: ${eventType}` }, { status: 400 });
    }

    return NextResponse.json({ success: true, ...emailResult });
  } catch (error) {
    console.error("Error in notify route:", error);
    return NextResponse.json({ error: error.message || "Internal Server Error" }, { status: 500 });
  }
}
