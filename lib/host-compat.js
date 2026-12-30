import { normalizeApiKey } from '@deepseek-ai/dsh-credentials';
import { LlmError } from '@deepseek-ai/dsh-llm';
export { appendPluginRecord, pluginRecordOf } from '@deepseek-ai/dsh-session-store';
export function assertUsableApiKey(raw, pkg, ref) {
    const checked = normalizeApiKey(raw);
    if (checked.ok)
        return checked.value;
    const problem = checked.reason === 'empty' ? 'is blank' : 'contains characters no HTTP header can carry';
    throw new LlmError(`${pkg}: the API key resolved from ${ref} ${problem}; set ${ref} to the raw key`, 'INVALID_CREDENTIAL');
}
/** Re-evaluate tool visibility for each model selection on both registry roots. */
export function registerFileTool(tools, tool, admitted) {
    const visible = (scope) => {
        if (scope === undefined)
            return true; // unscoped catalog
        if (!('session' in scope && 'model' in scope))
            return false; // preset, not an Agent
        const agent = scope;
        const selection = agent.model.current();
        return selection !== undefined && admitted(agent, selection);
    };
    tools.include({
        get: (name, scope) => name === tool.name && visible(scope) ? tool : undefined,
        getAll: scope => visible(scope) ? [tool] : [],
    });
}
