/**
 * The Privacy Policy and the Terms of Service, as data: the text of both
 * pages, unchanged and in English, the binding language. The pages around
 * them (src/site/pages/privacy.tsx, terms.tsx and legal.tsx) give them their
 * frame in each language and render them as plain HTML, which works without
 * JavaScript: Google's OAuth review reads these pages.
 *
 * When the text changes, change the date in src/config/site.ts too
 * (PRIVACY_UPDATED, TERMS_UPDATED).
 *
 * Inline markup in the strings:
 *
 *   **bold**   `code`   [label](href)
 *
 * and values filled in when the page is rendered, in braces:
 *
 *   {appHost}       the app's host (APP_URL), e.g. app.launchstack.app
 *   {privacyEmail}  the address for privacy requests (PRIVACY_EMAIL)
 *   {mailto}        mailto: that address
 *   {privacyPage}   the Privacy Policy, in the page's language
 *   {license}       the LICENSE file in the repository
 *
 * A link to http(s) opens in a new tab; anchors (#sharing), mailto and the
 * site's own pages do not.
 */

export type LegalBlock =
    | { kind: "p"; text: string }
    | { kind: "ul"; items: string[] }
    | { kind: "h3"; text: string }
    | { kind: "table"; head: string[]; rows: string[][] };

export interface LegalSection {
    /** The heading's id, the target of the page's contents and of links into the page. */
    id: string;
    title: string;
    blocks: LegalBlock[];
}

export interface LegalDocument {
    /** The plain-language paragraph shown above the full text. */
    summary: string;
    sections: LegalSection[];
}

const p = (text: string): LegalBlock => ({ kind: "p", text });
const ul = (...items: string[]): LegalBlock => ({ kind: "ul", items });
const h3 = (text: string): LegalBlock => ({ kind: "h3", text });

export const PRIVACY: LegalDocument = {
    summary:
        "Launchstack stores the files, notes and chats you put into your workspace so you can search them and ask questions about them. We use your data only to run the service for you. We don’t sell it, we don’t use it for advertising, and we don’t use it to train AI models. You can delete your content at any time, and you can ask us to delete your account by writing to [{privacyEmail}]({mailto}).",
    sections: [
        {
            id: "who-we-are",
            title: "Who we are",
            blocks: [
                p(
                    "This policy covers the hosted Launchstack service at **{appHost}** and this website. In this policy, “Launchstack”, “we” and “us” mean the team that operates that service. Questions go to [{privacyEmail}]({mailto})."
                ),
                p(
                    "Launchstack is also open-source software that anyone can run on their own servers. If you use a copy that someone else hosts, that operator decides how your data is handled, and this policy does not apply to it."
                ),
            ],
        },
        {
            id: "what-we-collect",
            title: "What we collect",
            blocks: [
                h3("Your account"),
                ul(
                    "Your name, email address and password. Passwords are stored only as a salted hash.",
                    "If you sign in with Google, the name, email address and profile photo on your Google account.",
                    "Anything you add to your profile, such as a photo, display name, job title, pronouns or time zone."
                ),
                h3("Your workspace"),
                ul(
                    "Files you upload, documents and mind maps you create, notes, chats, and the answers Launchstack generates for you.",
                    "Text extracted from your files so they can be searched, including transcripts of audio and video and text read from scanned pages.",
                    "Workspace members, roles, sharing settings, and a record of actions such as sharing a file, so admins can see who did what.",
                    "Settings and preferences you choose."
                ),
                h3("Accounts you connect"),
                p(
                    "If you connect Google Drive, Gmail, Notion, LinkedIn or Bluesky, we store the access token that service gives us and the data described under [Google user data](#google-user-data), below and under [who we share data with](#sharing). You can disconnect at any time."
                ),
                p(
                    "If you connect Notion, Launchstack can read only the pages and databases you choose on Notion’s own consent screen: their titles, contents, properties and edit dates. It copies them into a folder in your workspace that is private to whoever connected Notion until they share it, and checks them for changes every 15 minutes. It never creates, changes or deletes anything in Notion. Disconnecting in Launchstack deletes our stored token and revokes our access; you can also remove Launchstack from your Notion workspace’s connection settings. Copies already in your workspace stay until you delete them."
                ),
                p(
                    "Obsidian vaults you import are handled like any file you upload: your browser reads the notes in the vault you pick and sends them to your workspace, into a folder only you can see until you share it."
                ),
                h3("Technical information"),
                p(
                    "Your IP address, browser type and server logs, which we need to keep the service running and secure. We use cookies only to keep you signed in and to remember preferences such as your theme. We don’t use advertising or cross-site tracking cookies."
                ),
            ],
        },
        {
            id: "how-we-use-it",
            title: "How we use it",
            blocks: [
                ul(
                    "To provide the service: storing your content, making it searchable, answering your questions with citations, transcribing media, reading scanned documents, and publishing posts you schedule.",
                    "To keep accounts and workspaces secure and to prevent abuse.",
                    "To respond when you contact us."
                ),
                p(
                    "We don’t sell personal data, we don’t show ads, and we don’t use your content to train AI models."
                ),
            ],
        },
        {
            id: "ai-processing",
            title: "AI processing",
            blocks: [
                p(
                    "When you ask a question, upload a file or use an AI feature, the relevant text is sent to an AI model to produce the result: your question plus the passages from your workspace it needs. Answers, summaries and generated text come from a third-party AI model provider. Search indexing, and transcription of audio and video, use Google’s Gemini API, and scanned documents are read with Microsoft Azure Document Intelligence. We send content to these providers only to produce the result you asked for, through their business APIs."
                ),
            ],
        },
        {
            // Linked from this page and, as /privacy#google-user-data, from outside it.
            id: "google-user-data",
            title: "How Launchstack uses Google user data",
            blocks: [
                p(
                    "Launchstack (the app at **{appHost}**) can connect to your Google account. This section describes exactly which Google user data the app accesses, how it uses, stores, protects and shares that data, how long it keeps it, and how you can have it deleted. It applies only to data received through Google APIs."
                ),
                h3("1. Data accessed"),
                {
                    kind: "table",
                    head: ["Feature", "Google permission", "Data the app accesses"],
                    rows: [
                        [
                            "Sign in with Google",
                            "`openid`, `email`, `profile`",
                            "Your name, email address and profile photo",
                        ],
                        [
                            "Google Drive (optional)",
                            "`drive.file`",
                            "Only the files you choose with the Google file picker in Launchstack, and the files Launchstack creates for you: their names, types, contents and modification dates. The app cannot see any other file in your Drive.",
                        ],
                        [
                            "Gmail (optional)",
                            "`gmail.readonly`",
                            "Your email messages and their attachments: sender, recipients, subject, date, message body and attached files. Read-only: the app never sends, changes or deletes email.",
                        ],
                    ],
                },
                h3("2. How we use it"),
                ul(
                    "**Sign-in data** creates and identifies your Launchstack account and shows your name and photo to the people in your workspace.",
                    "**Drive files** you choose are copied into your workspace so you can search them and ask questions about them. When you create or link a Google Doc from Launchstack, the app writes it to a “LaunchStack” folder in your Drive and keeps the two copies in sync.",
                    "**Gmail messages** are copied into a private folder in your workspace that only you can see, so you can search them and get answers that cite them.",
                    "To answer a question you ask, the relevant passages, which may come from these files or emails, are sent to the AI providers listed below to produce your answer."
                ),
                p(
                    "We use Google user data only to provide and improve these user-facing features. We do not use it for advertising, we do not sell it, and we do not use it to determine credit-worthiness or for lending. We do not use Google Workspace API data to develop, improve or train generalized or non-personalized AI or machine-learning models."
                ),
                h3("3. How we store it"),
                p(
                    "Data from Google is stored in Launchstack’s database and file storage on Microsoft Azure servers in the United States, for as long as described in section 6. The OAuth refresh token Google gives us is encrypted before it is stored, and access tokens are short-lived."
                ),
                h3("4. How we protect it"),
                ul(
                    "All traffic to and from Launchstack and Google is encrypted with HTTPS (TLS).",
                    "Servers run on encrypted disks, and service credentials are kept in a managed secrets vault.",
                    "Synced Gmail messages are visible only to you. Drive files follow the sharing settings of your workspace, which are private to you by default.",
                    "Our team does not read your Google data, unless you ask us to for support, it is needed to investigate abuse or a security problem, or the law requires it."
                ),
                h3("5. Who we share it with"),
                p(
                    "We do not sell or rent Google user data, and we do not share it with advertisers or data brokers. We transfer it only:"
                ),
                ul(
                    "to the service providers that run the features above, namely Microsoft Azure for hosting and storage, and the AI model providers that answer your questions and index your files, each only as needed to provide the feature;",
                    "when the law requires it, or to protect people’s safety or the security of the service;",
                    "as part of a merger or sale of the service, in which case this policy keeps applying to the data;",
                    "with your explicit permission."
                ),
                h3("6. How long we keep it, and how to delete it"),
                ul(
                    "**Sign-in data** is kept while your account exists.",
                    "**Drive and Gmail copies** stay in your workspace until you delete them. You can delete any synced file or email at any time.",
                    "**Disconnecting** Google Drive or Gmail in Launchstack’s settings, or removing Launchstack at [myaccount.google.com/permissions](https://myaccount.google.com/permissions), deletes our stored token and revokes our access immediately. Files in your Google Drive and emails in your Gmail are never deleted.",
                    "**To delete all Google data** we hold about you, including synced copies, write to [{privacyEmail}]({mailto}). We delete it within 30 days, and copies in database backups expire within a further 30 days."
                ),
                h3("Limited Use"),
                p(
                    "Launchstack’s use and transfer of information received from Google APIs to any other app will adhere to the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy#additional_requirements_for_specific_api_scopes), including the Limited Use requirements. If we ever change how we use Google user data, we will update this policy and ask for your consent before the change applies to you."
                ),
            ],
        },
        {
            // Linked from "Accounts you connect" above.
            id: "sharing",
            title: "Who we share data with",
            blocks: [
                p(
                    "Inside Launchstack, files and chats are private to you by default. Other members of your workspace can see them only when you share them, or when you put them in a folder they can access."
                ),
                p("Outside Launchstack, these providers process data on our behalf:"),
                {
                    kind: "table",
                    head: ["Provider", "What for", "What they receive"],
                    rows: [
                        [
                            "Microsoft Azure (United States)",
                            "Hosting the service and its background jobs, file storage, database backups, and reading scanned documents",
                            "The data stored in the service, and scanned pages you upload",
                        ],
                        [
                            "Third-party AI model providers",
                            "AI answers, summaries and generated text",
                            "Your question and the passages from your workspace it needs",
                        ],
                        [
                            "Google",
                            "Sign-in, Drive and Gmail when you connect them, and search indexing and transcription through the Gemini API",
                            "What each feature needs, as described above",
                        ],
                        [
                            "Notion",
                            "Reading the pages you choose, only if you connect it",
                            "Requests for those pages and their content. Nothing from your workspace is sent to Notion",
                        ],
                        [
                            "LinkedIn and Bluesky",
                            "Publishing posts, only if you connect them",
                            "The posts and images you choose to publish",
                        ],
                        [
                            "EmailJS",
                            "Delivering messages sent through this website’s contact form",
                            "Your name, email address and message",
                        ],
                    ],
                },
                p(
                    "We may also disclose data if the law requires it, to protect people’s safety or the security of the service, or as part of a merger or sale of the service. If that happens, this policy keeps applying to your data."
                ),
            ],
        },
        {
            id: "how-long-we-keep-data",
            title: "How long we keep data",
            blocks: [
                ul(
                    "Your content stays in your workspace until you delete it or ask us to delete your account.",
                    "Deleting a document removes it from your workspace and from search results.",
                    "Database backups are kept for 30 days and then deleted.",
                    "When you ask us to delete your account, we delete your account and the content you own within 30 days. Copies in backups expire within a further 30 days."
                ),
            ],
        },
        {
            id: "security",
            title: "Security",
            blocks: [
                p(
                    "Connections to Launchstack are encrypted with HTTPS, passwords are stored as hashes, service credentials are kept in a managed secrets vault, and the servers run on encrypted disks. Access inside a workspace follows the roles and sharing settings its members choose. No system is perfectly secure; if we learn of a breach that affects your data, we’ll tell you."
                ),
            ],
        },
        {
            id: "your-choices-and-rights",
            title: "Your choices and rights",
            blocks: [
                p(
                    "You can view, edit and delete your content and profile in the product. To get a copy of your data, correct something you can’t change yourself, or delete your account, write to [{privacyEmail}]({mailto}). We’ll reply within 30 days. Depending on where you live, you may have further rights, such as objecting to certain processing. Ask us and we’ll help."
                ),
            ],
        },
        {
            id: "children",
            title: "Children",
            blocks: [
                p(
                    "Launchstack is not meant for children under 13, and we don’t knowingly collect their data. If you think a child has given us data, contact us and we’ll delete it."
                ),
            ],
        },
        {
            id: "where-data-is-stored",
            title: "Where data is stored",
            blocks: [
                p(
                    "The service runs in Microsoft Azure data centers in the United States. If you use Launchstack from another country, your data is transferred to and stored in the United States."
                ),
            ],
        },
        {
            id: "changes",
            title: "Changes to this policy",
            blocks: [
                p(
                    "When we change this policy we’ll update the date at the top. If a change materially affects how we use your data, we’ll tell you in the product or by email before it takes effect."
                ),
            ],
        },
        {
            id: "contact",
            title: "Contact",
            blocks: [
                p(
                    "Write to [{privacyEmail}]({mailto}) with any question about this policy or your data."
                ),
            ],
        },
    ],
};

export const TERMS: LegalDocument = {
    summary:
        "You own what you put into Launchstack. We host and process it only to run the service for you. Use Launchstack lawfully, check what the AI tells you before relying on it, and keep your account secure. The service is provided as it is, and it is still changing.",
    sections: [
        {
            id: "these-terms",
            title: "1. These terms",
            blocks: [
                p(
                    "These terms apply when you use the hosted Launchstack service at **{appHost}** or this website. “Launchstack”, “we” and “us” mean the team that operates that service. By creating an account or using the service, you agree to these terms and to our [Privacy Policy]({privacyPage}). If you use Launchstack on behalf of an organization, you confirm that you can accept these terms for it."
                ),
                p(
                    "The Launchstack source code is a separate matter. It is published under the [Apache 2.0 license]({license}), and that license, not these terms, governs copies you run yourself."
                ),
            ],
        },
        {
            id: "your-account",
            title: "2. Your account",
            blocks: [
                ul(
                    "Give accurate sign-up details, keep your password private, and tell us if you think someone else has accessed your account.",
                    "You’re responsible for what happens under your account.",
                    "You must be at least 13 years old to use Launchstack.",
                    "Workspace owners and admins control who can join a workspace and what each member can see and do."
                ),
            ],
        },
        {
            id: "your-content",
            title: "3. Your content",
            blocks: [
                p(
                    "You keep ownership of everything you upload, create or connect. You give us permission to store, copy, process and display your content only as needed to run the service for you and the people you share it with. That includes sending relevant passages to the AI providers listed in the Privacy Policy to produce answers. This permission ends when you delete the content or your account, except for copies in backups, which expire on the schedule in the Privacy Policy."
                ),
                p(
                    "Only upload content you have the right to use, and don’t connect accounts you aren’t allowed to connect."
                ),
            ],
        },
        {
            id: "acceptable-use",
            title: "4. Acceptable use",
            blocks: [
                p("Don’t use Launchstack to:"),
                ul(
                    "break the law, or infringe anyone’s intellectual property or privacy;",
                    "upload malware, or try to get around security or access controls;",
                    "access other people’s workspaces or data without permission, or probe, scrape or overload the service;",
                    "send spam or misleading posts through the social publishing features, or break the rules of the networks you publish to;",
                    "generate content that harasses people, sexualizes minors, or helps anyone cause serious harm."
                ),
                p("We may remove content or suspend accounts that break these rules."),
            ],
        },
        {
            id: "ai-features",
            title: "5. AI features",
            blocks: [
                p(
                    "Launchstack uses AI models to answer questions, summarize and draft. AI output can be wrong or incomplete, even when it cites your sources. Check important answers against the cited documents, and don’t treat output as legal, financial, medical or other professional advice. You’re responsible for how you use what Launchstack produces."
                ),
            ],
        },
        {
            id: "connected-services",
            title: "6. Connected services",
            blocks: [
                p(
                    "If you connect Google, LinkedIn, Bluesky or another service, your use of that service is also governed by its own terms. We aren’t responsible for third-party services, or for changes they make that affect an integration."
                ),
            ],
        },
        {
            id: "price-and-changes",
            title: "7. Price and changes to the service",
            blocks: [
                p(
                    "The hosted service is currently free. If we introduce paid features, we’ll tell you the price before you’re charged anything. Launchstack is under active development: features may change, move or be removed, and the service may sometimes be unavailable. We’ll try to give notice before removing something you rely on."
                ),
            ],
        },
        {
            id: "ending-your-use",
            title: "8. Ending your use",
            blocks: [
                p(
                    "You can stop using Launchstack at any time, and you can ask us to delete your account by writing to [{privacyEmail}]({mailto}). We may suspend or close an account that breaks these terms or puts the service or other users at risk. Where we can, we’ll tell you first and give you a chance to export your content. After an account is closed, its data is deleted as described in the Privacy Policy."
                ),
            ],
        },
        {
            id: "disclaimers",
            title: "9. Disclaimers",
            blocks: [
                p(
                    "The service is provided “as is” and “as available”. To the extent the law allows, we make no warranties, express or implied, including warranties of merchantability, fitness for a particular purpose, and non-infringement. We don’t promise that the service will be uninterrupted or error-free, or that it will never lose data. Keep your own copies of anything important."
                ),
            ],
        },
        {
            id: "limitation-of-liability",
            title: "10. Limitation of liability",
            blocks: [
                p(
                    "To the extent the law allows, we aren’t liable for indirect, incidental, special, consequential or punitive damages, or for lost profits, revenue or data. Our total liability for any claim about the service is limited to the greater of the amount you paid us in the 12 months before the claim, or US$100. Some places don’t allow these limits, so they may not all apply to you."
                ),
            ],
        },
        {
            id: "changes",
            title: "11. Changes to these terms",
            blocks: [
                p(
                    "When we change these terms we’ll update the date at the top. If a change is material, we’ll tell you in the product or by email before it takes effect. If you keep using Launchstack after that, the new terms apply."
                ),
            ],
        },
        {
            id: "contact",
            title: "12. Contact",
            blocks: [p("Questions about these terms go to [{privacyEmail}]({mailto}).")],
        },
    ],
};
