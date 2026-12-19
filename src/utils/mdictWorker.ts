import {
  clearLocalMdictCaches,
  hasMdictHeadwordPrefixAcrossAll,
  lookupMdictWord,
  prewarmMdictDictionaries,
  searchMdictHeadwordsAcrossAll,
} from './mdictStorage';

type MdictWorkerRequest =
  | { reqId: number; type: 'prewarm'; dictIds: string[] }
  | { reqId: number; type: 'lookupSingle'; dictId: string; rawWord: string }
  | { reqId: number; type: 'searchHeadwords'; dictIds: string[]; prefix: string; limit: number }
  | { reqId: number; type: 'hasPrefix'; dictIds: string[]; prefix: string }
  | { reqId: number; type: 'invalidate'; dictId?: string };

interface MdictWorkerResponse {
  reqId: number;
  ok: boolean;
  data?: unknown;
  error?: string;
}

const workerScope = self as unknown as {
  postMessage: (message: MdictWorkerResponse) => void;
  addEventListener: (
    type: 'message',
    listener: (event: MessageEvent<MdictWorkerRequest>) => void
  ) => void;
};

workerScope.addEventListener('message', async (event: MessageEvent<MdictWorkerRequest>) => {
  const msg = event.data;
  if (!msg || typeof msg.reqId !== 'number') return;

  try {
    if (msg.type === 'prewarm') {
      await prewarmMdictDictionaries(msg.dictIds);
      workerScope.postMessage({ reqId: msg.reqId, ok: true, data: null });
      return;
    }

    if (msg.type === 'lookupSingle') {
      const result = await lookupMdictWord(msg.dictId, msg.rawWord);
      workerScope.postMessage({ reqId: msg.reqId, ok: true, data: result });
      return;
    }

    if (msg.type === 'searchHeadwords') {
      const words = await searchMdictHeadwordsAcrossAll(msg.dictIds, msg.prefix, msg.limit);
      workerScope.postMessage({ reqId: msg.reqId, ok: true, data: words });
      return;
    }

    if (msg.type === 'hasPrefix') {
      const matched = await hasMdictHeadwordPrefixAcrossAll(msg.dictIds, msg.prefix);
      workerScope.postMessage({ reqId: msg.reqId, ok: true, data: matched });
      return;
    }

    if (msg.type === 'invalidate') {
      clearLocalMdictCaches(msg.dictId);
      workerScope.postMessage({ reqId: msg.reqId, ok: true, data: null });
      return;
    }

    workerScope.postMessage({
      reqId: (msg as { reqId: number }).reqId,
      ok: false,
      error: '未知的词库工作线程指令',
    });
  } catch (err) {
    workerScope.postMessage({
      reqId: msg.reqId,
      ok: false,
      error: err instanceof Error ? err.message : '词库查询失败',
    });
  }
});
