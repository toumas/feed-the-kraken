import acceptLanguage from "accept-language";
import { type NextRequest, NextResponse } from "next/server";
import { cookieName, languages, PICK } from "./app/i18n/settings";

acceptLanguage.languages([...languages]);

export const config = {
  // Avoid matching for static files, API routes, etc.
  matcher: [
    "/((?!api|_next|assets|favicon.ico|sw.js|site.webmanifest|.*\\..*).*)",
  ],
};

/**
 * Every page's address begins with its language. One without it, as in a QR
 * code, opens in the language the player picked, or else the one their
 * browser prefers. The server keeps the pick, for a year after the last visit
 * in that language: Safari forgets what a page's script saved after a week.
 */
export function middleware({ nextUrl, url, headers, cookies }: NextRequest) {
  const { pathname, search } = nextUrl;
  const saved = cookies.get(cookieName)?.value;
  const picked = languages.find((lng) => lng === saved);
  const language = languages.find((lng) => lng === pathname.split("/")[1]);
  if (!language) {
    const lng = picked ?? acceptLanguage.get(headers.get("Accept-Language"));
    return NextResponse.redirect(new URL(`/${lng}${pathname}${search}`, url));
  }

  // A link in another language is not a pick.
  const isPick = search === PICK;
  const response = isPick
    ? NextResponse.redirect(new URL(pathname, url))
    : NextResponse.next();
  if (isPick || picked === language)
    response.cookies.set(cookieName, language, {
      maxAge: 365 * 24 * 60 * 60,
    });
  return response;
}
