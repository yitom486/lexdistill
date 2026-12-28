import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArchiveMaterialSchema, ArchivedCatalogSchema, ArchivedHeadingSchema, ArchivedMaterialSchema, type ArchiveMaterial,
} from '@lexdistill/protocol';
import { usesLocalReview } from '../../platform/local-review.js';
import { assessmentDigest, localAssessment, writeAssessment } from '../../platform/assessment.js';
import { assessmentKey, assessmentRequest, scoped, type AssessmentScope } from '../../queries/assessment.js';

const local = { retry: false, networkMode: 'always', gcTime: 0 } as const;

export function useMaterialArchive(scope: AssessmentScope, enabled: boolean) {
  const client = useQueryClient();
  const catalog = useQuery({
    ...local, enabled, queryKey: [...assessmentKey(scope), 'materials'],
    queryFn: async ({ signal }) => scoped(scope, ArchivedCatalogSchema.parse(
      usesLocalReview(scope.userId) ? await localAssessment(scope.language, { kind: 'materials' })
        : await assessmentRequest(scope, 'materials', undefined, signal))),
  });
  const save = useMutation({
    ...local,
    mutationFn: async (material: ArchiveMaterial) => {
      const input = ArchiveMaterialSchema.parse(material);
      const desktop = usesLocalReview(scope.userId);
      const value = ArchivedHeadingSchema.parse(desktop
        ? await writeAssessment(scope.language, { kind: 'archive', material: input })
        : await assessmentRequest(scope, 'materials', input));
      const id = desktop ? await assessmentDigest(JSON.stringify(['archive-v1', scope.userId, scope.language, input])) : value.id;
      if (value.id !== id || value.label !== input.label || value.category !== input.category ||
        value.url !== input.url || value.rights !== input.rights) throw new Error('原文回执与输入不符，请核对原文库。');
      return value;
    },
    onSuccess: () => client.invalidateQueries({ queryKey: assessmentKey(scope) }),
  });
  const load = useMutation({
    ...local,
    mutationFn: async (id: string) => {
      const selected = catalog.data?.items.find(item => item.id === id);
      if (!selected) throw new Error('原文目录已变化，请刷新后重试。');
      const result = scoped(scope, ArchivedMaterialSchema.parse(
        usesLocalReview(scope.userId) ? await localAssessment(scope.language, { kind: 'material', id })
          : await assessmentRequest(scope, 'materials/' + id)));
      const { material } = result;
      if (result.id !== id || result.revision !== selected.revision || material.label !== selected.label ||
          material.category !== selected.category || material.url !== selected.url || material.rights !== selected.rights) {
        throw new Error('原文版本不符，请刷新后重试。');
      }
      return result;
    },
  });
  return { catalog, save, load, busy: save.isPending || load.isPending, reset: () => { save.reset(); load.reset(); } };
}
