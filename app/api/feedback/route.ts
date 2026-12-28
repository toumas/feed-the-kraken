import { Resend } from "resend";

const resend = new Resend(process.env.RESEND_API_KEY);

/** Emails a player's feedback. The phone reads only whether it was sent. */
export async function POST(request: Request) {
  const { message, email, gameState } = await request.json();
  const { error } = await resend.emails.send({
    from: "Feed the Kraken Feedback <feed-the-kraken-feedback@feed-the-kraken-feedback.ukko.la>",
    to: process.env.FEEDBACK_EMAIL ?? "",
    subject: "New Feedback Received - Feed the Kraken Companion",
    // Plain text: a mail program shows it as typed, "<" and all.
    text: `${message}

-- Sent from the Feed the Kraken Companion
User Email: ${email || "Anonymous"}
Anonymized Game State: ${JSON.stringify(gameState, null, 2)}`,
  });
  if (error) console.error("Feedback was not sent:", error);
  return new Response(null, { status: error ? 502 : 204 });
}
