"use client";

import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import i18next from "./i18next";

export function useT(ns?: string, options?: { keyPrefix?: string }) {
  const params = useParams();
  const lng =
    typeof params?.lng === "string" ? params.lng : i18next.resolvedLanguage;

  const [activeLng, setActiveLng] = useState(i18next.resolvedLanguage);

  useEffect(() => {
    if (activeLng === i18next.resolvedLanguage) return;
    setActiveLng(i18next.resolvedLanguage);
  }, [activeLng]);

  useEffect(() => {
    if (!lng || i18next.resolvedLanguage === lng) return;
    i18next.changeLanguage(lng);
  }, [lng]);

  // Translate in the page's language, not the shared instance's: on the
  // server one instance serves every request, so its language is whichever
  // request set it last.
  return useTranslation(ns, { ...options, lng });
}
