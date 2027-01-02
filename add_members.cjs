const fs = require('fs');
const crypto = require('crypto');
const zlib = require('zlib');

// MEMBERS may be gzip+base64 ("gz1:" prefix, dashboard publish;
// plain v2 JSON exceeds GitHub's 48KB secret limit).
function decodeMembers(value) {
    const text = String(value || '').trim();
    if (text.startsWith('gz1:')) {
        return zlib.gunzipSync(Buffer.from(text.slice(4), 'base64')).toString('utf8');
    }
    return text;
}
function encodeMembers(json) {
    return 'gz1:' + zlib.gzipSync(Buffer.from(json, 'utf8'), { level: 9 }).toString('base64');
}

const OPENING_QUOTES = new Set(['"', "'", '“', '„', '‟', '‘', '‚', '‛']);
const CLOSING_QUOTES = new Set(['"', "'", '”', '„', '‟', '’', '‚', '‛']);
const ALL_QUOTES = new Set([...OPENING_QUOTES, ...CLOSING_QUOTES]);

function isQuotePair(open, close) {
    if (open === '"' && (close === '"' || close === '”')) return true;
    if (open === "'" && (close === "'" || close === '’')) return true;
    if (open === '“' && (close === '”' || close === '“' || close === '"')) return true;
    if (open === '‘' && (close === '’' || close === '‘' || close === "'")) return true;
    return open === close;
}

function parseNamesInput(input) {
    if (!input || !input.trim()) return [];
    const names = [];
    let current = '';
    let activeQuote = null;

    for (let i = 0; i < input.length; i++) {
        const char = input[i];

        if (!activeQuote) {
            if (OPENING_QUOTES.has(char) && (current.trim().length === 0 || i === 0 || input[i - 1] === ',' || input[i - 1] === ' ')) {
                activeQuote = char;
                current += char;
            } else if (char === ',') {
                names.push(current);
                current = '';
            } else {
                current += char;
            }
        } else {
            current += char;
            if (isQuotePair(activeQuote, char)) {
                activeQuote = null;
            }
        }
    }

    if (current.length > 0) {
        names.push(current);
    }

    return names
        .map(n => {
            let s = n.trim();
            while (s.length >= 2) {
                const first = s[0];
                const last = s[s.length - 1];
                if (OPENING_QUOTES.has(first) && CLOSING_QUOTES.has(last) && isQuotePair(first, last)) {
                    s = s.slice(1, -1).trim();
                } else if (ALL_QUOTES.has(first) && ALL_QUOTES.has(last)) {
                    s = s.slice(1, -1).trim();
                } else {
                    break;
                }
            }
            while (s.length > 0 && ALL_QUOTES.has(s[0])) {
                s = s.slice(1).trim();
            }
            while (s.length > 0 && ALL_QUOTES.has(s[s.length - 1])) {
                s = s.slice(0, -1).trim();
            }
            s = s.replace(/,\s+/g, ',');
            return s;
        })
        .filter(n => n.length > 0);
}

function nameKey(name) {
    return String(name).replace(/[\s,]+/g, '').toLowerCase();
}

function processMembers(existingJson, namesInput) {
    const newNames = parseNamesInput(namesInput);
    let parsed = null;
    if (existingJson && existingJson.trim()) {
        try {
            parsed = JSON.parse(decodeMembers(existingJson));
        } catch (e) {
            console.warn('Warning: existing MEMBERS secret is not valid JSON. Starting with an empty list.');
        }
    }

    // v2 roster object exported from the dashboard: append unknown names
    // as temporary people (tmp- ids). The dashboard issues a real P-ID
    // when such a name is confirmed there; a later dashboard re-export
    // replaces this secret, so also add the person in the dashboard
    // roster or the temporary entry disappears on the next export.
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        if (parsed.v !== 2 || !Array.isArray(parsed.people) || !Array.isArray(parsed.families)) {
            throw new Error(
                'Existing MEMBERS secret is a JSON object, not a legacy name array or v2 roster. ' +
                'Refusing to overwrite it. No changes were made.'
            );
        }
        const roster = JSON.parse(JSON.stringify(parsed));
        const known = new Set();
        for (const person of roster.people) {
            if (person && typeof person.name === 'string') known.add(nameKey(person.name));
            for (const alias of (person && person.aliases) || []) known.add(nameKey(alias));
        }
        for (const family of roster.families) {
            if (family && typeof family.label === 'string') known.add(nameKey(family.label));
            for (const alias of (family && family.aliases) || []) known.add(nameKey(alias));
            for (const member of (family && family.memberNames) || []) known.add(nameKey(member));
        }
        const addedNames = [];
        for (const name of newNames) {
            if (known.has(nameKey(name))) continue;
            known.add(nameKey(name));
            roster.people.push({
                personId: 'tmp-' + crypto.randomUUID(),
                name,
                familyId: null,
                familyLabel: null,
                aliases: [name],
            });
            addedNames.push(name);
        }
        if (addedNames.length > 0) roster.generatedAt = new Date().toISOString();
        return {
            updatedMembers: roster.people,
            updatedJson: encodeMembers(JSON.stringify(roster)),
            addedNames,
            addedCount: addedNames.length,
            totalCount: roster.people.length + roster.families.length,
            format: 'v2',
        };
    }

    let existing = Array.isArray(parsed) ? parsed : [];
    const existingSet = new Set(existing);
    const addedNames = [];
    for (const name of newNames) {
        if (!existingSet.has(name)) {
            existingSet.add(name);
            existing.push(name);
            addedNames.push(name);
        }
    }
    existing.sort((a, b) => a.localeCompare(b, 'ko'));
    return {
        updatedMembers: existing,
        updatedJson: encodeMembers(JSON.stringify(existing)),
        addedNames,
        addedCount: addedNames.length,
        totalCount: existing.length,
        format: 'legacy',
    };
}

function readNamesInput() {
    if (typeof process.env.NEW_NAMES === 'string') {
        return process.env.NEW_NAMES;
    }
    const eventPath = process.env.GITHUB_EVENT_PATH;
    if (eventPath && fs.existsSync(eventPath)) {
        try {
            const payload = JSON.parse(fs.readFileSync(eventPath, 'utf8'));
            return typeof payload?.inputs?.names === 'string' ? payload.inputs.names : '';
        } catch (e) {
            console.warn('Warning: failed to read GITHUB_EVENT_PATH.');
        }
    }
    return '';
}

if (require.main === module) {
    const existingJson = process.env.EXISTING_MEMBERS || '[]';
    const namesInput = readNamesInput();

    let result;
    try {
        result = processMembers(existingJson, namesInput);
    } catch (e) {
        console.error('[add-members] ERROR: ' + e.message);
        process.exit(1);
    }

    console.log(`[add-members] Added ${result.addedCount} new member(s)`);
    console.log(`[add-members] Format: ${result.format}; total entries now ${result.totalCount}`);

    const outputFile = process.env.OUTPUT_FILE;
    if (outputFile) {
        fs.writeFileSync(outputFile, result.updatedJson, { encoding: 'utf8', mode: 0o600 });
    }

    const githubOutput = process.env.GITHUB_OUTPUT;
    if (githubOutput) {
        fs.appendFileSync(githubOutput, `added_count=${result.addedCount}\n`);
    } else if (!outputFile) {
        console.log('Updated JSON:', result.updatedJson);
    }
}

module.exports = { processMembers, parseNamesInput };
