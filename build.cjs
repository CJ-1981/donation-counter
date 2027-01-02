#!/usr/bin/env node
const crypto = require('crypto');
const fs = require('fs');
const zlib = require('zlib');
const path = require('path');

const PLACEHOLDER = '__ENCRYPTED_MEMBERS_PLACEHOLDER__';
const SOURCE_FILE = path.join(__dirname, 'dist', 'index.html');
const DIST_DIR = path.join(__dirname, 'dist');
const PBKDF2_ITERATIONS = 210000;

function encryptMembers(jsonString, memberKey) {
    const salt = crypto.randomBytes(16);
    const iv = crypto.randomBytes(12);
    const key = crypto.pbkdf2Sync(memberKey, salt, PBKDF2_ITERATIONS, 32, 'sha256');
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(jsonString, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    const payload = Buffer.concat([ciphertext, tag]);
    return `v1:${PBKDF2_ITERATIONS}:${salt.toString('base64')}:${iv.toString('base64')}:${payload.toString('base64')}`;
}

function main() {
    const membersJson = process.env.MEMBERS;
    const memberKey = process.env.MEMBER_KEY;

    if (!membersJson || !memberKey) {
        console.error('ERROR: MEMBERS and MEMBER_KEY environment variables are required.');
        process.exit(1);
    }

    // Dashboard publish stores MEMBERS gzip+base64 ("gz1:" prefix)
    // because plain v2 JSON exceeds GitHub's 48KB secret limit.
    // Manual paste of plain JSON is still accepted.
    let membersText = membersJson.trim();
    if (membersText.startsWith('gz1:')) {
        try {
            membersText = zlib.gunzipSync(Buffer.from(membersText.slice(4), 'base64')).toString('utf8');
        } catch (e) {
            console.error('ERROR: MEMBERS gz1 payload could not be decompressed.');
            process.exit(1);
        }
    }
    let members;
    try {
        members = JSON.parse(membersText);
    } catch (e) {
        console.error('ERROR: Invalid MEMBERS format. Must be valid JSON: a legacy name array or a v2 roster object.');
        process.exit(1);
    }

    // Legacy: non-empty array of names. v2 roster object (design §3.1):
    // { v: 2, generatedAt, rosterVersion, people[], families[] }.
    // Only counts are logged, never names.
    if (Array.isArray(members)) {
        if (members.length === 0 || !members.every(name => typeof name === 'string')) {
            console.error('ERROR: Legacy MEMBERS must be a non-empty JSON array of name strings.');
            process.exit(1);
        }
        console.log('[build] Found ' + members.length + ' member(s) to encrypt (legacy roster).');
    } else if (members && typeof members === 'object' && members.v === 2) {
        if (!Array.isArray(members.people) || !Array.isArray(members.families)) {
            console.error('ERROR: v2 roster MEMBERS must have people and families arrays.');
            process.exit(1);
        }
        if (members.people.length + members.families.length === 0) {
            console.error('ERROR: v2 roster MEMBERS has no people or families.');
            process.exit(1);
        }
        console.log(
            '[build] Found v2 roster to encrypt: ' +
            members.people.length + ' people, ' +
            members.families.length + ' families' +
            (typeof members.rosterVersion === 'string' ? ', rosterVersion ' + members.rosterVersion : '') +
            '.'
        );
    } else {
        console.error('ERROR: Invalid MEMBERS format. Must be a legacy name array or a v2 roster object (v: 2).');
        process.exit(1);
    }

    const jsonString = JSON.stringify(members);
    const encrypted = encryptMembers(jsonString, memberKey);

    if (!encrypted) {
        console.error('ERROR: Encryption failed.');
        process.exit(1);
    }

    console.log('[build] Members encrypted successfully.');

    let html = fs.readFileSync(SOURCE_FILE, 'utf8');

    if (!html.includes(PLACEHOLDER)) {
        console.error('ERROR: Placeholder not found in ' + SOURCE_FILE);
        process.exit(1);
    }

    html = html.replace(PLACEHOLDER, () => encrypted);

    if (!fs.existsSync(DIST_DIR)) {
        fs.mkdirSync(DIST_DIR, { recursive: true });
    }

    const outputFile = path.join(DIST_DIR, 'index.html');
    fs.writeFileSync(outputFile, html, 'utf8');

    console.log('[build] Successfully wrote ' + outputFile);
}

main();
