'use client';

import { createOpenAPIPage } from 'fumadocs-openapi/ui';

export const OpenAPIPage = createOpenAPIPage({
  playground: {
    enabled: false,
    // The samples take their credential from the playground's fields, which start
    // empty and print a bare `Authorization: Bearer `. Any value here is masked,
    // so the header reads `Bearer ********`.
    transformAuthInputs: (fields) =>
      fields.map((field) => ({ ...field, defaultValue: 'ciele_sk' })),
  },
  showResponseSchema: true,
  generateTypeScriptDefinitions: false,
});
