import * as credentials from '@deepseek-ai/dsh-credentials';
import * as llm from '@deepseek-ai/dsh-llm';
import * as session from '@deepseek-ai/dsh-session';
// DSH 0.3 moved the key predicate to credentials and leaves diagnostics to
// each provider. Never put the supplied key in a failure or a log.
const keyHost = 'normalizeApiKey' in credentials ? credentials : llm;
const { normalizeApiKey } = keyHost;
export function assertUsableApiKey(raw, pkg, ref) {
    const checked = normalizeApiKey(raw);
    if (checked.ok)
        return checked.value;
    const problem = checked.reason === 'empty' ? 'is blank' : 'contains characters no HTTP header can carry';
    throw new llm.LlmError(`${pkg}: the API key resolved from ${ref} ${problem}; set ${ref} to the raw key`, 'INVALID_CREDENTIAL');
}
const storePackage = '@deepseek-ai/dsh-session-store';
export const { appendPluginRecord, pluginRecordOf } = 'appendPluginRecord' in session ? session : await import(storePackage);
/** 0.2 captures the activation condition with the step. In 0.3 a registry
 * serves both native and PTC roots. Check the current selection on each read
 * so model switches and either provider's shared file preference take effect. */
export function registerFileTool(tools, tool, admitted) {
    if (!tools.include) {
        tools.register(tool, { when: ({ agent, modelSelection }) => admitted(agent, modelSelection) });
        return;
    }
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
