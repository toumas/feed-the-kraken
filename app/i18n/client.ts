"use client";

import { useParams } from "next/navigation";
import { useTranslation } from "react-i18next";
import "./i18next";

/**
 * Translates in the page's language, not the shared instance's: on the server
 * one instance serves every request, so its language is whichever request set
 * it last.
 */
export function useT(ns?: string) {
  const { lng } = useParams<{ lng?: string }>();
  return useTranslation(ns, { lng });
}
