/**
 * ADO optimistic-concurrency (TF26071 / WorkItemRevisionMismatchException)
 * retry helper (#1617): back-to-back writes to the same work item can reject
 * the read-then-patch tag update on stale revision. Retrying re-fetches tags.
 */

var CONFLICT_TOKENS = ['TF26071', 'WorkItemRevisionMismatchException', '600122'];

function conflictTextOf(value) {
    if (!value) return '';
    if (typeof value === 'string') return value;
    if (value.message) return String(value.message);
    return JSON.stringify(value);
}

function isAdoRevisionConflict(value) {
    var text = conflictTextOf(value);
    for (var i = 0; i < CONFLICT_TOKENS.length; i++) {
        if (text.indexOf(CONFLICT_TOKENS[i]) !== -1) return true;
    }
    return false;
}

function runSingleAttempt(fn) {
    try {
        var res = fn();
        return { ok: !isAdoRevisionConflict(res), value: res, thrown: false };
    } catch (err) {
        return { ok: false, error: err, retryable: isAdoRevisionConflict(err), thrown: true };
    }
}

function retryOnAdoRevisionConflict(fn) {
    for (var attempt = 0; attempt < 2; attempt++) {
        var step = runSingleAttempt(fn);
        if (step.ok) return step.value;
        if (step.thrown && !step.retryable) throw step.error;
    }
    return fn();
}

module.exports = {
    isAdoRevisionConflict: isAdoRevisionConflict,
    retryOnAdoRevisionConflict: retryOnAdoRevisionConflict
};
