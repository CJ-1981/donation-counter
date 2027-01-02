// Roster (헌금자명단) payload handling for the donation tracker autocomplete.
//
// The encrypted payload injected at build time decrypts to either:
//   - legacy: string[] of member names, or
//   - v2: { v: 2, generatedAt, rosterVersion, people[], families[] }
//     exported from the dashboard roster (see design doc
//     donation-counter-명단연동-설계.md §3.1). Aliases are globally unique,
//     so an exact alias match identifies exactly one person/family.
//
// Temp people created in the new-name dialog live in localStorage under a
// separate key; they never touch the encrypted roster.

export interface RosterPerson {
  personId: string
  name: string
  familyId: string | null
  familyLabel: string | null
  aliases: string[]
}

export interface RosterFamily {
  familyId: string
  label: string
  memberNames: string[]
  aliases: string[]
}

export type ParsedRoster =
  | { kind: 'legacy'; members: string[] }
  | {
      kind: 'v2'
      generatedAt: string | null
      rosterVersion: string | null
      people: RosterPerson[]
      families: RosterFamily[]
    }

// A person first seen at counting time, created via the new-name dialog.
// personId is a tmp- id; the dashboard issues a real P-ID on confirmation.
export interface TempPerson {
  personId: string
  name: string
  familyId: string | null
  familyLabel: string | null
  createdAt: string
}

export const TEMP_PEOPLE_KEY = 'church_roster_temp_people'
export const KEY_CACHE_PREF_KEY = 'church_member_key_cache'
export const ROSTER_INFO_KEY = 'church_roster_info'
export const MEMBER_KEY_KEY = 'church_member_key'
export const NAME_HISTORY_KEY = 'church_name_history'

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
}

function nullableString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null
}

export function parseRosterPayload(parsed: unknown): ParsedRoster | null {
  if (Array.isArray(parsed)) {
    if (parsed.length > 0 && parsed.every(item => typeof item === 'string')) {
      return { kind: 'legacy', members: parsed }
    }
    return null
  }
  if (!isPlainObject(parsed) || parsed.v !== 2) return null
  if (!Array.isArray(parsed.people) || !Array.isArray(parsed.families)) return null

  const people: RosterPerson[] = []
  for (const raw of parsed.people) {
    if (!isPlainObject(raw)) continue
    const personId = nullableString(raw.personId)
    const name = nullableString(raw.name)
    if (!personId || !name) continue
    people.push({
      personId,
      name,
      familyId: nullableString(raw.familyId),
      familyLabel: nullableString(raw.familyLabel),
      aliases: stringArray(raw.aliases),
    })
  }

  const families: RosterFamily[] = []
  for (const raw of parsed.families) {
    if (!isPlainObject(raw)) continue
    const familyId = nullableString(raw.familyId)
    const label = nullableString(raw.label)
    if (!familyId || !label) continue
    families.push({
      familyId,
      label,
      memberNames: stringArray(raw.memberNames),
      aliases: stringArray(raw.aliases),
    })
  }

  return {
    kind: 'v2',
    generatedAt: nullableString(parsed.generatedAt),
    rosterVersion: nullableString(parsed.rosterVersion),
    people,
    families,
  }
}

// Same normalisation as the dashboard's nameKey: strip spaces/commas,
// lowercase. Used for exact-match auto-linking of typed names.
export function nameKey(name: string): string {
  return name.replace(/[\s,]+/g, '').toLowerCase()
}

// KOREAN CHOSUNG (INITIAL CONSONANT) EXTRACTION
export function getChosung(str: string): string {
  const CHOSUNG_LIST = ['ㄱ', 'ㄲ', 'ㄴ', 'ㄷ', 'ㄸ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅃ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅉ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ']
  let result = ''
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i) - 44032
    if (code > -1 && code < 11172) {
      result += CHOSUNG_LIST[Math.floor(code / 588)]
    } else {
      result += str.charAt(i)
    }
  }
  return result
}

export interface RosterIds {
  personId?: string
  familyId?: string
  isNewPerson?: boolean
}

// One searchable row: a person, a family, or a temp person.
// displayName is the recorded spelling (default alias).
export interface RosterEntry {
  key: string
  kind: 'person' | 'family' | 'temp'
  displayName: string
  representativeName: string
  // Family label for a person in a family; null for solo people and
  // for family entries themselves.
  familyLabel: string | null
  ids: RosterIds
  // Tier-3 search keys (aliases, member names, family label).
  secondaryKeys: { text: string; showAsAlias: boolean }[]
  // Family entries only: member names, for display in pickers.
  memberNames?: string[]
}

export function buildRosterEntries(roster: ParsedRoster, tempPeople: TempPerson[]): RosterEntry[] {
  const entries: RosterEntry[] = []
  if (roster.kind === 'v2') {
    for (const person of roster.people) {
      const displayName = person.aliases[0] ?? person.name
      const secondaryKeys: RosterEntry['secondaryKeys'] = []
      for (const alias of person.aliases) {
        if (alias !== displayName) secondaryKeys.push({ text: alias, showAsAlias: true })
      }
      if (person.familyLabel) {
        secondaryKeys.push({ text: person.familyLabel, showAsAlias: false })
      }
      entries.push({
        key: `person:${person.personId}`,
        kind: 'person',
        displayName,
        representativeName: person.name,
        familyLabel: person.familyLabel,
        ids: {
          personId: person.personId,
          ...(person.familyId ? { familyId: person.familyId } : {}),
        },
        secondaryKeys,
      })
    }
    for (const family of roster.families) {
      const displayName = family.aliases[0] ?? family.label
      const secondaryKeys: RosterEntry['secondaryKeys'] = []
      for (const alias of family.aliases) {
        if (alias !== displayName) secondaryKeys.push({ text: alias, showAsAlias: true })
      }
      for (const memberName of family.memberNames) {
        secondaryKeys.push({ text: memberName, showAsAlias: false })
      }
      entries.push({
        key: `family:${family.familyId}`,
        kind: 'family',
        displayName,
        representativeName: family.label,
        familyLabel: null,
        ids: { familyId: family.familyId },
        secondaryKeys,
        memberNames: family.memberNames,
      })
    }
  }
  for (const temp of tempPeople) {
    entries.push({
      key: `temp:${temp.personId}`,
      kind: 'temp',
      displayName: temp.name,
      representativeName: temp.name,
      familyLabel: temp.familyLabel,
      ids: {
        personId: temp.personId,
        ...(temp.familyId ? { familyId: temp.familyId } : {}),
        isNewPerson: true,
      },
      secondaryKeys: temp.familyLabel ? [{ text: temp.familyLabel, showAsAlias: false }] : [],
    })
  }
  return entries
}

// Exact-match index over representative names and aliases (plus legacy
// member names and temp people). A key that would map to two different
// targets is dropped (ambiguous) so auto-linking never guesses; alias
// uniqueness in the roster should make that impossible in practice.
export function buildExactMatchIndex(
  roster: ParsedRoster,
  tempPeople: TempPerson[]
): Map<string, RosterIds> {
  const index = new Map<string, RosterIds>()
  const ambiguous = new Set<string>()
  const add = (spelling: string, ids: RosterIds) => {
    const key = nameKey(spelling)
    if (!key || ambiguous.has(key)) return
    const existing = index.get(key)
    if (!existing) {
      index.set(key, ids)
      return
    }
    if (
      existing.personId !== ids.personId ||
      existing.familyId !== ids.familyId ||
      Boolean(existing.isNewPerson) !== Boolean(ids.isNewPerson)
    ) {
      index.delete(key)
      ambiguous.add(key)
    }
  }

  if (roster.kind === 'legacy') {
    for (const member of roster.members) add(member, {})
  } else {
    for (const person of roster.people) {
      const ids: RosterIds = {
        personId: person.personId,
        ...(person.familyId ? { familyId: person.familyId } : {}),
      }
      add(person.name, ids)
      for (const alias of person.aliases) add(alias, ids)
    }
    for (const family of roster.families) {
      const ids: RosterIds = { familyId: family.familyId }
      add(family.label, ids)
      for (const alias of family.aliases) add(alias, ids)
    }
  }
  for (const temp of tempPeople) {
    add(temp.name, {
      personId: temp.personId,
      ...(temp.familyId ? { familyId: temp.familyId } : {}),
      isNewPerson: true,
    })
  }
  return index
}

export interface RosterSearchHit {
  entry: RosterEntry
  // Text that matched, when it is not the display name and should be
  // shown next to it ("홍길동 ← Gildong Hong"). Null otherwise.
  matchedAlias: string | null
  // Highlight range within the display name (or within matchedAlias).
  matchIndex: number
  matchLength: number
}

function matchIn(text: string, queryLower: string, queryChosung: string): { index: number; length: number; literal: boolean } | null {
  const textLower = text.toLowerCase()
  const literalIdx = textLower.indexOf(queryLower)
  if (literalIdx !== -1) return { index: literalIdx, length: queryLower.length, literal: true }
  const chosungIdx = getChosung(textLower).indexOf(queryChosung)
  if (chosungIdx !== -1) return { index: chosungIdx, length: queryChosung.length, literal: false }
  return null
}

// Priority: 1) representative-name literal, 2) representative chosung,
// 3) alias/member/family-label match. Stable within a tier, cap 50.
export function searchRosterEntries(entries: RosterEntry[], query: string): RosterSearchHit[] {
  const queryLower = query.toLowerCase()
  const queryChosung = getChosung(queryLower)
  const tiers: RosterSearchHit[][] = [[], [], []]

  for (const entry of entries) {
    const repMatch = matchIn(entry.representativeName, queryLower, queryChosung)
    // The display name (default alias) is what gets recorded; matching it
    // counts as a representative match so it highlights in place.
    const displayMatch =
      entry.displayName !== entry.representativeName
        ? matchIn(entry.displayName, queryLower, queryChosung)
        : null
    const primary = displayMatch ?? repMatch
    if (primary) {
      const tier = primary.literal ? 0 : 1
      tiers[tier].push({
        entry,
        // Matched the representative name but a different spelling is
        // recorded: show where the match came from.
        matchedAlias: !displayMatch && repMatch ? entry.representativeName : null,
        matchIndex: primary.index,
        matchLength: primary.length,
      })
      continue
    }
    for (const secondary of entry.secondaryKeys) {
      const match = matchIn(secondary.text, queryLower, queryChosung)
      if (match) {
        tiers[2].push({
          entry,
          matchedAlias: secondary.showAsAlias ? secondary.text : null,
          matchIndex: secondary.showAsAlias ? match.index : -1,
          matchLength: secondary.showAsAlias ? match.length : 0,
        })
        break
      }
    }
  }

  return [...tiers[0], ...tiers[1], ...tiers[2]].slice(0, 50)
}

// --- Temp people persistence ---

export function loadTempPeople(): TempPerson[] {
  try {
    const raw = localStorage.getItem(TEMP_PEOPLE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (item): item is TempPerson =>
        isPlainObject(item) &&
        typeof item.personId === 'string' &&
        item.personId.startsWith('tmp-') &&
        typeof item.name === 'string' &&
        item.name.trim().length > 0
    ).map(item => ({
      personId: item.personId,
      name: item.name,
      familyId: nullableString(item.familyId),
      familyLabel: nullableString(item.familyLabel),
      createdAt: typeof item.createdAt === 'string' ? item.createdAt : '',
    }))
  } catch {
    return []
  }
}

export function saveTempPeople(tempPeople: TempPerson[]): void {
  try {
    if (tempPeople.length === 0) {
      localStorage.removeItem(TEMP_PEOPLE_KEY)
    } else {
      localStorage.setItem(TEMP_PEOPLE_KEY, JSON.stringify(tempPeople))
    }
  } catch {
    // ignore storage failures; temp people still work for this session
  }
}

export function newTempPersonId(): string {
  const uuid =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : Math.random().toString(36).substring(2, 15)
  return `tmp-${uuid}`
}

// --- Shared-device key cache preference (default: cache, as before) ---

export function isKeyCacheEnabled(): boolean {
  try {
    return localStorage.getItem(KEY_CACHE_PREF_KEY) !== 'off'
  } catch {
    return true
  }
}

export function setKeyCacheEnabled(enabled: boolean): void {
  try {
    if (enabled) {
      localStorage.removeItem(KEY_CACHE_PREF_KEY)
    } else {
      localStorage.setItem(KEY_CACHE_PREF_KEY, 'off')
      localStorage.removeItem(MEMBER_KEY_KEY)
    }
  } catch {
    // ignore
  }
}

// --- Roster info snapshot for the settings panel (counts only, no names) ---

export interface RosterInfo {
  kind: 'legacy' | 'v2'
  rosterVersion: string | null
  peopleCount: number
  familyCount: number
  memberCount: number
}

export function saveRosterInfo(roster: ParsedRoster): void {
  const info: RosterInfo =
    roster.kind === 'legacy'
      ? { kind: 'legacy', rosterVersion: null, peopleCount: 0, familyCount: 0, memberCount: roster.members.length }
      : {
          kind: 'v2',
          rosterVersion: roster.rosterVersion,
          peopleCount: roster.people.length,
          familyCount: roster.families.length,
          memberCount: 0,
        }
  try {
    localStorage.setItem(ROSTER_INFO_KEY, JSON.stringify(info))
  } catch {
    // ignore
  }
  window.dispatchEvent(new Event('roster_info_changed'))
}

export function loadRosterInfo(): RosterInfo | null {
  try {
    const raw = localStorage.getItem(ROSTER_INFO_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!isPlainObject(parsed)) return null
    if (parsed.kind !== 'legacy' && parsed.kind !== 'v2') return null
    return {
      kind: parsed.kind,
      rosterVersion: nullableString(parsed.rosterVersion),
      peopleCount: typeof parsed.peopleCount === 'number' ? parsed.peopleCount : 0,
      familyCount: typeof parsed.familyCount === 'number' ? parsed.familyCount : 0,
      memberCount: typeof parsed.memberCount === 'number' ? parsed.memberCount : 0,
    }
  } catch {
    return null
  }
}

// 명단 파기: drop the cached key, temp people, recent-name history and the
// roster info snapshot, and tell the tracker to lock. Donation logs and
// cash counts are not touched.
export function wipeRosterData(): void {
  try {
    localStorage.removeItem(MEMBER_KEY_KEY)
    localStorage.removeItem(TEMP_PEOPLE_KEY)
    localStorage.removeItem(NAME_HISTORY_KEY)
    localStorage.removeItem(ROSTER_INFO_KEY)
  } catch {
    // ignore
  }
  window.dispatchEvent(new Event('roster_wiped'))
  window.dispatchEvent(new Event('roster_info_changed'))
}
