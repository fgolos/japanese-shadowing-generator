// Copy to config.js (git-ignored) and fill in your own project's values. Only PUBLIC values belong
// here: the project URL and the publishable key (sb_publishable_...). Never paste a secret key,
// a service-role key, the database password or any other provider key: the page refuses them, and they
// must not be in this folder at all.
window.LISTENER_CONFIG = {
  supabaseUrl: "https://YOUR-PROJECT-REF.supabase.co",
  publishableKey: "sb_publishable_...",
  cloudLibraryEnabled: false, // #142 mixed catalog (opt-in)
  cloudLibraryCutoverApproved: false // #144 canonical only, after verified cutover
};
