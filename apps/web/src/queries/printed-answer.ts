import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { PrintedKeySchema } from '@lexdistill/document-model';
import { PrintedDraftSchema, PrintedPreviewSchema, PrintedTargetSchema, type PrintedRef } from '@lexdistill/protocol';
import { DEFAULT_AGENT_RUNTIME_ID } from '../config/agent-runtimes.js';
import { GATEWAY_BASE_URL } from '../lib/api-client.js';
import { GatewayRequestError,readGatewayErrorCode,readGatewayUserMessage } from '../lib/gateway-error.js';
import { getPlatform } from '../platform/capabilities.js';
import { usePreferencesStore } from '../stores/usePreferencesStore.js';
import { QUERY_KEYS } from './query-keys.js';

export function usePrintedAnswer(userId:string, ref:PrintedRef) {
  const client = useQueryClient();
  const preferences = usePreferencesStore();
  const model = { runtimeId:preferences.agentRuntimeId || DEFAULT_AGENT_RUNTIME_ID,
    modelId:preferences.coachModelId, effort:preferences.coachEffort || null };
  const [filePath,setPath] = useState('');
  const [includeNext,setIncludeNext] = useState(false);
  const [groupHint,setGroupHint] = useState('');
  const [page,setPage] = useState('');
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const post = async (action:string, fields:object = {}) => {
    const request = new AbortController();
    controller.current = request;
    let response:Response;
    try {
      response = await fetch(GATEWAY_BASE_URL+'/api/textbook-keys/'+encodeURIComponent(userId)+'/'+action,{
        method:'POST', headers:{'Content-Type':'application/json'}, signal:request.signal,
        body:JSON.stringify({ ...ref,...fields }),
      });
      const data:unknown = await response.json();
      if (!response.ok) throw new GatewayRequestError(readGatewayUserMessage(data,'核对失败。'), {code:readGatewayErrorCode(data)});
      return data;
    } catch (error) {
      if (request.signal.aborted) throw new Error('已停止等待，本次不采用识别结果。');
      if (error instanceof TypeError) throw new Error('无法连接学习服务，请刷新后检查核对状态。');
      throw error;
    } finally { if (controller.current === request) controller.current = null; }
  };
  const options = { retry:false, gcTime:0 } as const;
  const locate = useMutation({ ...options, mutationFn: async () => PrintedTargetSchema.parse(await post('locate')),
    onSuccess: target => setPage(target.hintPage?.toString() ?? '') });
  const preview = useMutation({ ...options, mutationFn: async () =>
    PrintedPreviewSchema.parse(await post('preview',{filePath,page:Number(page),includeNext})) });
  const read = useMutation({ ...options, mutationFn: async () =>
    PrintedDraftSchema.parse(await post('read',{preview:preview.data,model,consent:true,
      ...(locate.data?.group === null ? {groupHint:groupHint.trim()} : {})})) });
  const confirm = useMutation({ ...options, mutationFn: async () =>
    PrintedKeySchema.parse(await post('confirm',{draft:read.data,confirmed:true})),
    onSettled: async () => {
      await Promise.all([QUERY_KEYS.TEXTBOOKS,QUERY_KEYS.DOCUMENTS].map(queryKey => client.invalidateQueries({queryKey})));
    } });
  const reset = () => { preview.reset(); read.reset(); confirm.reset(); };
  const pick = useMutation({ ...options, mutationFn: () => getPlatform().pickFile({ filterName:'教材 PDF',extensions:['pdf'] }),
    onSuccess: path => { if (path) { reset(); setPath(path); } } });
  const steps = [locate,pick,preview,read,confirm];
  return {
    locate,pick,preview,read,confirm,model,page,filePath,
    retrySave: confirm.error instanceof GatewayRequestError && confirm.error.code === 'E_PRINTED_STORAGE',
    includeNext,groupHint,
    toggleNext:(value:boolean) => { reset(); setIncludeNext(value); },
    updateHint:(value:string) => { setGroupHint(value); },
    updatePage:(value:string) => { reset(); setPage(value); },
    updatePath:(value:string) => { reset(); pick.reset(); setPath(value); },
    previewPage:() => { reset(); preview.mutate(); },
    cancel:() => controller.current?.abort(),
    pending:steps.some(step => step.isPending), error:steps.find(step => step.error)?.error,
  };
}
