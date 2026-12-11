"use client";

import { type ChangeEvent, type FormEvent, useId, useRef, useState } from "react";
import emailjs from "@emailjs/browser";
import { Send } from "lucide-react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { cn } from "~/lib/utils";

import s from "./contact.module.css";

/*
 * The contact form. It sends as it always has: through EmailJS to the team's
 * inbox, with the same service, template, public key (EmailJS's public
 * identifiers, meant to be in the page) and template fields, and it reports
 * success only once EmailJS has accepted the message.
 *
 * Its words arrive as props in the page's language (contactPage). It checks
 * the fields itself, so each problem is said in that language, next to its
 * field, and the first field to fix takes focus.
 *
 * Without JavaScript nothing can send it. Its method is POST so that a
 * submit then never puts what was typed into the address bar, the history or
 * a server log, as a GET's query string would.
 */

export interface ContactWords {
    /** The form's heading, for screen readers. */
    title: string;
    name: string;
    email: string;
    emailHint: string;
    subject: string;
    message: string;
    send: string;
    sending: string;
    sent: string;
    failed: string;
    errors: {
        name: string;
        email: string;
        emailInvalid: string;
        subject: string;
        message: string;
    };
}

type Field = "from_name" | "from_email" | "subject" | "message";
const FIELDS: Field[] = ["from_name", "from_email", "subject", "message"];
type Values = Record<Field, string>;
const EMPTY: Values = { from_name: "", from_email: "", subject: "", message: "" };

const EMAIL = /^\S+@\S+\.\S+$/;

function problems(values: Values, words: ContactWords): Partial<Record<Field, string>> {
    const found: Partial<Record<Field, string>> = {};
    if (!values.from_name.trim()) found.from_name = words.errors.name;
    if (!values.from_email.trim()) found.from_email = words.errors.email;
    else if (!EMAIL.test(values.from_email.trim())) found.from_email = words.errors.emailInvalid;
    if (!values.subject.trim()) found.subject = words.errors.subject;
    if (!values.message.trim()) found.message = words.errors.message;
    return found;
}

export function ContactForm({ words }: { words: ContactWords }) {
    const id = useId();
    const [values, setValues] = useState<Values>(EMPTY);
    const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
    const [status, setStatus] = useState<"idle" | "sending" | "sent" | "failed">("idle");
    const fields = useRef<Partial<Record<Field, HTMLInputElement | HTMLTextAreaElement | null>>>(
        {}
    );
    const sending = status === "sending";

    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (sending) return;
        const found = problems(values, words);
        setErrors(found);
        const first = FIELDS.find(field => found[field]);
        if (first) {
            setStatus("idle");
            fields.current[first]?.focus();
            return;
        }
        setStatus("sending");
        try {
            await emailjs.send(
                "service_q0kr5dd",
                "template_vaka75k",
                { ...values, to_name: "Launchstack Support" },
                { publicKey: "DSuoTHVw3sJe7tFVJ" }
            );
            setStatus("sent");
            setValues(EMPTY);
        } catch {
            setStatus("failed");
        }
    }

    function change(field: Field) {
        return (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
            const { value } = event.target;
            setValues(previous => ({ ...previous, [field]: value }));
            // A problem goes away as it is fixed; a sent or failed note, once the next message starts.
            if (errors[field]) setErrors(previous => ({ ...previous, [field]: undefined }));
            if (status === "sent" || status === "failed") setStatus("idle");
        };
    }

    /** What a field is described by: its problem when it has one, else its hint if it has one. */
    function describedBy(field: Field, hint = false): string | undefined {
        if (errors[field]) return `${id}-${field}-error`;
        return hint ? `${id}-${field}-hint` : undefined;
    }

    function problem(field: Field) {
        return errors[field] ? (
            <p id={`${id}-${field}-error`} className={s.error}>
                {errors[field]}
            </p>
        ) : null;
    }

    const field = (name: Field) => ({
        id: `${id}-${name}`,
        name,
        value: values[name],
        onChange: change(name),
        "aria-invalid": errors[name] ? true : undefined,
        ref: (element: HTMLInputElement | HTMLTextAreaElement | null) => {
            fields.current[name] = element;
        },
    });

    return (
        <form
            className={s.form}
            noValidate
            method="post"
            aria-labelledby={`${id}-title`}
            aria-busy={sending || undefined}
            onSubmit={event => void submit(event)}
        >
            <h2 id={`${id}-title`} className="sr-only">
                {words.title}
            </h2>
            <div className={s.field}>
                <label htmlFor={`${id}-from_name`}>{words.name}</label>
                <Input
                    {...field("from_name")}
                    autoComplete="name"
                    aria-describedby={describedBy("from_name")}
                    className="h-11"
                />
                {problem("from_name")}
            </div>
            <div className={s.field}>
                <label htmlFor={`${id}-from_email`}>{words.email}</label>
                <Input
                    {...field("from_email")}
                    type="email"
                    autoComplete="email"
                    aria-describedby={describedBy("from_email", true)}
                    className="h-11"
                />
                {problem("from_email") ?? (
                    <p id={`${id}-from_email-hint`} className={s.hint}>
                        {words.emailHint}
                    </p>
                )}
            </div>
            <div className={cn(s.field, s.wide)}>
                <label htmlFor={`${id}-subject`}>{words.subject}</label>
                <Input
                    {...field("subject")}
                    aria-describedby={describedBy("subject")}
                    className="h-11"
                />
                {problem("subject")}
            </div>
            <div className={cn(s.field, s.wide)}>
                <label htmlFor={`${id}-message`}>{words.message}</label>
                <Textarea
                    {...field("message")}
                    rows={6}
                    aria-describedby={describedBy("message")}
                    className="min-h-[148px] resize-y"
                />
                {problem("message")}
            </div>
            <div className={cn(s.wide, s.actions)}>
                <Button type="submit" size="lg" aria-disabled={sending || undefined}>
                    {sending ? words.sending : words.send}
                    <Send aria-hidden="true" className="size-[15px]" />
                </Button>
                <p
                    role="status"
                    className={cn(
                        s.status,
                        status === "sent" && s.sent,
                        status === "failed" && s.failed
                    )}
                >
                    {status === "sent" ? words.sent : status === "failed" ? words.failed : null}
                </p>
            </div>
        </form>
    );
}
