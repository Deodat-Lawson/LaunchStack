import type { Locale } from "~/i18n/locales";

/**
 * What every page module takes. Each page of the site is a module in
 * src/site/pages/ with:
 *
 *   export default async function XPage({ locale, ...params }: PageProps & Params)
 *   export async function xMetadata(locale, ...params): Promise<Metadata>
 *
 * The route files in app/(en) and app/(zh)/zh-CN are thin wrappers that pass
 * their language (and params) to the module, so both languages render the
 * same page. A page module renders itself inside <Shell locale path>.
 */
export interface PageProps {
    locale: Locale;
}
