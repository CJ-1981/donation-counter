const fs = require('fs');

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

function processMembers(existingJson, namesInput) {
    let existing = [];
    if (existingJson && existingJson.trim()) {
        let parsed;
        try {
            parsed = JSON.parse(existingJson);
        } catch (e) {
            console.warn('Warning: existing MEMBERS secret is not valid JSON. Starting with an empty list.');
        }
        if (Array.isArray(parsed)) {
            existing = parsed;
        } else if (parsed && typeof parsed === 'object') {
            // v2 roster object: names are managed in the dashboard roster
            // now. Fail loudly instead of overwriting the secret with a
            // name-only array.
            if (parsed.v === 2) {
                throw new Error(
                    'Existing MEMBERS secret is a v2 roster object. ' +
                    'add_members only works with the legacy name array; ' +
                    'update the roster in the dashboard and re-export it instead. ' +
                    'No changes were made.'
                );
            }
            throw new Error(
                'Existing MEMBERS secret is a JSON object, not a legacy name array. ' +
                'Refusing to overwrite it. No changes were made.'
            );
        }
    }

    const newNames = parseNamesInput(namesInput);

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
        updatedJson: JSON.stringify(existing),
        addedNames,
        addedCount: addedNames.length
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
    console.log(`[add-members] Total member count is now ${result.updatedMembers.length}`);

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
