import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const BASE_PROFILE = "__base__";

export const profileIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/u);

export const selectedProfileSchema = z.union([
  profileIdSchema,
  z.literal(BASE_PROFILE),
]);

export const hostSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
});
export type CodexHost = z.infer<typeof hostSchema>;

const profileMetadataSchema = z.object({
  id: profileIdSchema,
  model: z.string().nullable(),
  modelProvider: z.string().nullable(),
  reasoningEffort: z.string().nullable(),
});
export type CodexProfileMetadata = z.infer<typeof profileMetadataSchema>;

export const profileSchema = profileMetadataSchema.extend({
  hostIds: z.array(z.string().min(1)).min(1).max(256),
});
export type CodexProfile = z.infer<typeof profileSchema>;

export const threadChoiceSchema = z.object({
  profileId: selectedProfileSchema,
  source: z.enum(["new-thread", "fork", "project", "default"]),
});
export type ThreadChoice = z.infer<typeof threadChoiceSchema>;

export const hostContract = defineRpcContract({
  discoverProfiles: {
    input: z.null(),
    output: z.object({
      codexHome: z.string(),
      profiles: z.array(profileMetadataSchema).max(256),
    }),
    experimental_retryable: true,
  },
  prepareProfile: {
    input: z.object({ profileId: profileIdSchema }),
    output: z.object({
      wrapperPath: z.string().min(1),
      args: z.array(z.string()).max(2048),
    }),
  },
  prepareCatalog: {
    input: z.null(),
    output: z.object({
      wrapperPath: z.string().min(1),
      args: z.array(z.string()).max(2048),
    }),
  },
  listModels: {
    input: z.object({ profileId: profileIdSchema.nullable() }),
    output: z.object({
      models: z.array(z.string().min(1)).max(512),
      defaultModel: z.string().min(1).nullable(),
    }),
  },
});

export const rpcContract = defineRpcContract({
  profiles_list: {
    input: z.union([
      z.null(),
      z.object({ projectId: z.string().min(1).nullable() }),
    ]),
    output: z.object({
      profiles: z.array(profileSchema),
      projectDefaults: z.record(z.string(), selectedProfileSchema),
      hostErrors: z.array(
        z.object({
          hostId: z.string(),
          hostName: z.string(),
          message: z.string(),
        }),
      ),
      hosts: z.array(hostSchema),
      primaryHostId: z.string().min(1).nullable(),
      projectHostIds: z.array(z.string().min(1)),
      projectDefaultHostId: z.string().min(1).nullable(),
    }),
  },
  profiles_for_executor: {
    input: z
      .object({
        projectId: z.string().min(1),
        hostId: z.string().min(1).nullable().optional(),
        environmentId: z.string().min(1).nullable().optional(),
      })
      .refine((value) => !(value.hostId && value.environmentId), {
        message: "hostId and environmentId are mutually exclusive",
      }),
    output: z.object({
      hostId: z.string().min(1).nullable(),
      profiles: z.array(profileSchema),
      error: z.string().nullable(),
    }),
  },
  profiles_get_pending: {
    input: z.object({ projectId: z.string().min(1) }),
    output: z.object({ profileId: selectedProfileSchema.nullable() }),
  },
  profiles_set_pending: {
    input: z.object({
      projectId: z.string().min(1),
      profileId: selectedProfileSchema.nullable(),
    }),
    output: z.object({ ok: z.literal(true) }),
  },
  profiles_set_default: {
    input: z.object({
      projectId: z.string().min(1),
      profileId: selectedProfileSchema.nullable(),
    }),
    output: z.object({ ok: z.literal(true) }),
  },
  profiles_refresh_models: {
    input: z
      .object({
        projectId: z.string().min(1),
        profileId: selectedProfileSchema,
        hostId: z.string().min(1).nullable().optional(),
        environmentId: z.string().min(1).nullable().optional(),
      })
      .refine((value) => !(value.hostId && value.environmentId), {
        message: "hostId and environmentId are mutually exclusive",
      }),
    output: z.object({
      models: z.array(z.string()),
      defaultModel: z.string().nullable(),
      error: z.string().nullable(),
      hostId: z.string().min(1).nullable(),
    }),
  },
  profiles_threads: {
    input: z.object({ threadIds: z.array(z.string().min(1)).max(200) }),
    output: z.object({ threads: z.record(z.string(), threadChoiceSchema) }),
  },
});
