import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent';
import * as session from '@deepseek-ai/dsh-session';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
export declare function assertUsableApiKey(raw: string, pkg: string, ref: string): string;
export declare const appendPluginRecord: <K extends keyof session.PluginRecordMap>(target: session.Session, type: K, data: session.PluginRecordMap[K]) => session.SessionSeq, pluginRecordOf: (event: session.SessionEvent) => session.PluginRecord | undefined;
type Admission = (agent: Agent, selection: Readonly<ModelSelection>) => boolean;
interface FileToolRegistry {
    register(tool: ToolDefinition, options: {
        when(input: {
            agent: Agent;
            modelSelection: Readonly<ModelSelection>;
        }): boolean;
    }): void;
    include?(source: {
        get(name: string, scope?: object): ToolDefinition | undefined;
        getAll(scope?: object): readonly ToolDefinition[];
    }): void;
}
/** 0.2 captures the activation condition with the step. In 0.3 a registry
 * serves both native and PTC roots. Check the current selection on each read
 * so model switches and either provider's shared file preference take effect. */
export declare function registerFileTool(tools: FileToolRegistry, tool: ToolDefinition, admitted: Admission): void;
export {};
