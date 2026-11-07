/** Pi's documented primary-key bindings. Additional/custom bindings must be
 * explicit in the selected models.json/auth.json snapshot. Never forward the
 * operator's entire environment to a model process. */
const primaryKeys: Record<string, string[]> = {
  anthropic: ["ANTHROPIC_API_KEY"], "ant-ling": ["ANT_LING_API_KEY"], openai: ["OPENAI_API_KEY"],
  deepseek: ["DEEPSEEK_API_KEY"], nvidia: ["NVIDIA_API_KEY"], "nvidia-nim": ["NVIDIA_API_KEY"], google: ["GEMINI_API_KEY"],
  "github-copilot": ["COPILOT_GITHUB_TOKEN"], mistral: ["MISTRAL_API_KEY"], groq: ["GROQ_API_KEY"], cerebras: ["CEREBRAS_API_KEY"],
  xai: ["XAI_API_KEY"], openrouter: ["OPENROUTER_API_KEY"], "vercel-ai-gateway": ["AI_GATEWAY_API_KEY"],
  zai: ["ZAI_API_KEY"], "zai-coding-plan": ["ZAI_API_KEY"], "zai-coding-plan-cn": ["ZAI_CODING_CN_API_KEY"],
  opencode: ["OPENCODE_API_KEY"], "opencode-go": ["OPENCODE_API_KEY"], radius: ["RADIUS_API_KEY"], typesafe: ["TYPESAFE_API_KEY"],
  huggingface: ["HF_TOKEN"], fireworks: ["FIREWORKS_API_KEY"], together: ["TOGETHER_API_KEY"], baseten: ["BASETEN_API_KEY"],
  "kimi-coding": ["KIMI_API_KEY"], meta: ["META_API_KEY"], minimax: ["MINIMAX_API_KEY"], "minimax-cn": ["MINIMAX_CN_API_KEY"],
  moonshotai: ["MOONSHOT_API_KEY"], "moonshotai-cn": ["MOONSHOT_API_KEY"], "qwen-token-plan": ["QWEN_TOKEN_PLAN_API_KEY"],
  azure: ["AZURE_OPENAI_API_KEY", "AZURE_OPENAI_BASE_URL", "AZURE_OPENAI_RESOURCE_NAME", "AZURE_OPENAI_API_VERSION", "AZURE_OPENAI_DEPLOYMENT_NAME_MAP"],
  "azure-openai-responses": ["AZURE_OPENAI_API_KEY", "AZURE_OPENAI_ENDPOINT", "AZURE_OPENAI_API_VERSION", "AZURE_OPENAI_DEPLOYMENT_NAME_MAP"]
};
export function selectedPiProviderEnvironment(provider: string): Record<string, string> {
  return Object.fromEntries((primaryKeys[provider] ?? []).filter(name => process.env[name] !== undefined).map(name => [name, process.env[name]!]));
}
