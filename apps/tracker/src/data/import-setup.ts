/**
 * Account setup helpers: the account form (shared by "Add account" and
 * account settings), and what Irminsul needs to upload on its own.
 */

import { accountInput, GENSHIN_SERVERS, type GenshinServer } from '@gdt/shared'
import type { AccountInput } from '@/api'
import { t } from '@/i18n'
import { serverLabel } from './overview'

/**
 * The base URL Irminsul posts to. It appends `/genshin-accounts-public/...`
 * itself, so this is the site's own `/api` (https://teyvat.me/api
 * in production; the old https://genshin-tracker.475.dev/api still works).
 */
export function trackerApiUrl(): string {
  return `${window.location.origin}/api`
}

/** The server select's options, in the language on screen. */
export function serverOptions(): { value: GenshinServer | null; label: string }[] {
  return [
    { value: null, label: t('transfer.account.notSet') },
    ...GENSHIN_SERVERS.map((value) => ({ value, label: serverLabel(value) ?? value })),
  ]
}

export interface AccountFormValues {
  name: string
  uid: string
  server: GenshinServer | null
}

export type AccountFormErrors = Partial<Record<keyof AccountFormValues, string>>

const FIELD_MESSAGES = {
  name: 'transfer.account.nameError',
  uid: 'transfer.account.uidError',
  server: 'transfer.account.serverError',
} as const satisfies Record<keyof AccountFormValues, string>

export function emptyAccountForm(): AccountFormValues {
  return { name: '', uid: '', server: null }
}

/** Normalises the form the way the server stores it: blank fields become null. */
export function accountFormInput(values: AccountFormValues): AccountInput {
  return {
    name: values.name.trim() || null,
    uid: values.uid.replace(/\s+/g, '') || null,
    server: values.server,
  }
}

/** Validates against the same schema the Worker uses. */
export function validateAccountForm(
  values: AccountFormValues,
): { ok: true; input: AccountInput } | { ok: false; errors: AccountFormErrors } {
  const input = accountFormInput(values)
  const result = accountInput.safeParse(input)
  if (result.success) return { ok: true, input }
  const errors: AccountFormErrors = {}
  for (const issue of result.error.issues) {
    const field = issue.path[0]
    if (field === 'name' || field === 'uid' || field === 'server') {
      errors[field] ??= t(FIELD_MESSAGES[field])
    }
  }
  return { ok: false, errors }
}
