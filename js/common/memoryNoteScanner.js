/**
 * Pure Markdown Note Scanner for `.fah/memory/notes/*.md` — js/common/memoryNoteScanner.js
 *
 * Parses `flutter_agent_memory` Markdown note frontmatter (`id`, `tags`,
 * `sensitive`, `title`) and ranks role-tag + subsystem-tag matches directly
 * from `.fah/memory/notes/*.md` when the external `agent_memory` CLI binary is
 * not installed on the runner (e.g. `fa` CI containers).
 *
 * GraalJS-compatible: var / plain functions only, no Node-only APIs.
 */
'use strict';

function normalizeTagToken(tag) {
    return String(tag || '').trim().toLowerCase().replace(/^#+/, '');
}

function hasIntersection(tags, targetTags) {
    for (var i = 0; i < tags.length; i++) {
        var norm = normalizeTagToken(tags[i]);
        if (norm && targetTags.indexOf(norm) !== -1) return true;
    }
    return false;
}

function selectNestedRecord(r) {
    if (r.note) return r.note;
    if (r.answer) return r.answer;
    return r.question || r;
}

function firstNonEmptyField(a, b, c) {
    if (a) return a;
    return b || c || '';
}

function isTruthyFlag(val) {
    if (val === true || val === 1) return true;
    if (typeof val !== 'string') return false;
    return /^["']?(true|yes|on|1)["']?$/i.test(val.trim());
}

function isSensitiveRecord(rec, r, tags) {
    if (isTruthyFlag(rec.sensitive) || isTruthyFlag(r.sensitive)) return true;
    return hasIntersection(tags, ['sensitive', 'private', 'hidden']);
}

function unwrapMemoryRecord(item) {
    var r = item || {};
    var rec = selectNestedRecord(r);
    var tags = rec.tags || r.tags || [];
    var rawText = firstNonEmptyField(rec.text, rec.content, rec.title) || r.text || '';
    return {
        id: rec.id || r.id || '',
        tags: tags,
        sensitive: isSensitiveRecord(rec, r, tags),
        text: String(rawText).replace(/\s+/g, ' ').trim()
    };
}

function scoreMemoryEntry(entry, roleTags, extraTags) {
    if (entry.sensitive || !entry.text || !hasIntersection(entry.tags, roleTags)) return 0;
    return extraTags.length && hasIntersection(entry.tags, extraTags) ? 2 : 1;
}

function formatScoredEntry(entry) {
    var visibleTags = [];
    for (var i = 0; i < entry.tags.length; i++) {
        var t = String(entry.tags[i] || '').trim();
        if (t && t.charAt(0) !== '#') visibleTags.push(t);
    }
    var idPrefix = entry.id ? ('`id=' + entry.id + '` ') : '';
    var tagLabel = (visibleTags.length ? visibleTags : entry.tags).join(', ');
    return '- ' + idPrefix + '`[' + tagLabel + ']` ' + entry.text.slice(0, 360);
}

function rankAndFormatItems(items, roleTags, extraTags) {
    var scored = [];
    for (var i = 0; i < items.length; i++) {
        var entry = unwrapMemoryRecord(items[i]);
        var s = scoreMemoryEntry(entry, roleTags, extraTags);
        if (s > 0) scored.push({ score: s, idx: i, line: formatScoredEntry(entry) });
    }
    scored.sort(function (a, b) {
        return b.score !== a.score ? (b.score - a.score) : (b.idx - a.idx);
    });
    var lines = [];
    for (var j = 0; j < scored.length && lines.length < 12; j++) {
        lines.push(scored[j].line);
    }
    return lines.join('\n');
}

function parseSearchTagsOutput(raw, roleTags, extraTags) {
    var parsed = JSON.parse(raw);
    var items = Array.isArray(parsed) ? parsed : ((parsed && parsed.results) || []);
    return rankAndFormatItems(items, roleTags, extraTags || []);
}

function unquoteYamlScalar(val) {
    var s = String(val || '').trim();
    var first = s.charAt(0);
    var last = s.charAt(s.length - 1);
    var quoted = s.length >= 2 && ((first === '"' && last === '"') || (first === '\'' && last === '\''));
    return quoted ? s.slice(1, -1).replace(/\\"/g, '"').replace(/\\n/g, ' ') : s;
}

function parseFrontmatterTags(fm) {
    var inline = fm.match(/^tags:\s*\[([^\]]*)\]/m);
    if (!inline) return [];
    var parts = inline[1].split(',');
    var out = [];
    for (var i = 0; i < parts.length; i++) {
        var t = unquoteYamlScalar(parts[i]);
        if (t) out.push(t);
    }
    return out;
}

function splitNoteFrontmatter(text) {
    if (text.indexOf('---\n') !== 0 && text.indexOf('---\r\n') !== 0) return null;
    var end = text.indexOf('\n---', 3);
    if (end === -1) return null;
    var fm = text.slice(4, end);
    if (/^(sensitive|private|hidden):\s*["']?(true|yes|on|1)["']?\s*$/im.test(fm)) return null;
    return { fm: fm, body: text.slice(end + 4) };
}

function extractFrontmatterField(fm, key) {
    var m = fm.match(new RegExp('^' + key + ':\\s*(.+)$', 'm'));
    return m ? unquoteYamlScalar(m[1]) : '';
}

function parseMarkdownNoteContent(raw) {
    var parts = splitNoteFrontmatter(String(raw || ''));
    if (!parts) return null;
    var cleanBody = parts.body.replace(/^\r?\n/, '').replace(/^#\s*Note:[^\n]*\n+/, '').replace(/\*\*By:\*\*[\s\S]*$/, '').trim();
    return {
        id: extractFrontmatterField(parts.fm, 'id'),
        tags: parseFrontmatterTags(parts.fm),
        text: cleanBody || extractFrontmatterField(parts.fm, 'title')
    };
}

function readMarkdownNoteSafe(fileReadFn, fullPath) {
    try {
        return parseMarkdownNoteContent(fileReadFn({ path: fullPath }));
    } catch (eRead) {
        return null;
    }
}

function collectRecentNotes(fileReadFn, prefix, agentMemoryPath, files) {
    var items = [];
    var limit = Math.min(files.length, 200);
    for (var i = 0; i < limit; i++) {
        var name = String(files[i] || '').trim();
        if (name.slice(-3) !== '.md') continue;
        var parsed = readMarkdownNoteSafe(fileReadFn, prefix + agentMemoryPath + '/notes/' + name);
        if (parsed) items.push(parsed);
    }
    return items;
}

function scanNotesFromFiles(files, fileReadFn, workingDir, agentMemoryPath, roleTags, extraTags) {
    if (typeof fileReadFn !== 'function' || !files || !files.length) return '';
    var prefix = workingDir ? (workingDir + '/') : '';
    var items = collectRecentNotes(fileReadFn, prefix, agentMemoryPath, files);
    return rankAndFormatItems(items, roleTags, extraTags || []);
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        parseSearchTagsOutput: parseSearchTagsOutput,
        parseMarkdownNoteContent: parseMarkdownNoteContent,
        scanNotesFromFiles: scanNotesFromFiles
    };
}
