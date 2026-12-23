/**
 * Recommended answer of a story question.
 *
 * Every question ends with one concrete recommended answer. Unanswered questions fall back to it,
 * so a question without one is invalid and fails the job before any tracker write.
 */

/** The "Recommended Answer" section (also the legacy "Recommended Decision" label), or ''. */
function extract(description) {
    var match = /Recommended (?:Answer|Decision)\W*([\s\S]*)$/i.exec(description || '');
    return match ? match[1].trim() : '';
}

/**
 * @param {Object[]} questions entries of questions.json
 * @param {function(Object): string} readBody the question description text for an entry
 * @throws when any question has no recommended answer; the message lists them
 */
function assertAll(questions, readBody) {
    var missing = [];
    questions.forEach(function (entry, i) {
        if (!extract(readBody(entry))) {
            missing.push((i + 1) + '. ' + (entry.summary || entry.description || 'question'));
        }
    });
    if (missing.length > 0) {
        throw new Error(
            missing.length + ' question(s) have no "Recommended Answer" section: ' + missing.join('; ') +
            ' — every question must end with one concrete recommended answer'
        );
    }
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { extract: extract, assertAll: assertAll };
}
