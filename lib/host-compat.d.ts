import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
export { appendPluginRecord, pluginRecordOf } from '@deepseek-ai/dsh-session-store';
export declare function assertUsableApiKey(raw: string, pkg: string, ref: string): string;
type Admission = (agent: Agent, selection: Readonly<ModelSelection>) => boolean;
interface FileToolRegistry {
    include(source: {
        get(name: string, scope?: object): ToolDefinition | undefined;
        getAll(scope?: object): readonly ToolDefinition[];
    }): void;
}
/** Re-evaluate tool visibility for each model selection on both registry roots. */
export declare function registerFileTool(tools: FileToolRegistry, tool: ToolDefinition, admitted: Admission): void;
