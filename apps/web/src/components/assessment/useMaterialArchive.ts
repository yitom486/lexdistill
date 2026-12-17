import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArchivedCatalogSchema, ArchivedHeadingSchema, ArchivedMaterialSchema, type ArchiveMaterial,
} from '@lexdistill/protocol';
import { assessmentKey, assessmentRequest, scoped, type AssessmentScope } from '../../queries/assessment.js';

const local = { retry: false, networkMode: 'always', gcTime: 0 } as const;

export function useMaterialArchive(scope: AssessmentScope, enabled: boolean) {
  const client = useQueryClient();
  const catalog = useQuery({
    ...local, enabled, queryKey: [...assessmentKey(scope), 'materials'],
    queryFn: async ({ signal }) => scoped(scope, ArchivedCatalogSchema.parse(
      await assessmentRequest(scope, 'materials', undefined, signal))),
  });
  const save = useMutation({
    ...local,
    mutationFn: async (input: ArchiveMaterial) => {
      const value = ArchivedHeadingSchema.parse(await assessmentRequest(scope, 'materials', input));
      if (value.label !== input.label || value.category !== input.category ||
        value.url !== input.url || value.rights !== input.rights) throw new Error('原文回执与输入不符，请核对原文库。');
      return value;
    },
    onSuccess: () => client.invalidateQueries({ queryKey: assessmentKey(scope) }),
  });
  const load = useMutation({
    ...local,
    mutationFn: async (id: string) => {
      const result = scoped(scope, ArchivedMaterialSchema.parse(await assessmentRequest(scope, 'materials/' + id)));
      if (result.id !== id) throw new Error('原文版本不符，请刷新后重试。');
      return result;
    },
  });
  return { catalog, save, load, busy: save.isPending || load.isPending, reset: () => { save.reset(); load.reset(); } };
}
