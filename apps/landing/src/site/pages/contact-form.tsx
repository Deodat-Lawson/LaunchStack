"use client";

import React, { type FormEvent, useState } from "react";
import { Mail, MessageSquare } from "lucide-react";
import emailjs from "@emailjs/browser";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";

/*
 * The contact form, as it works today: it sends through EmailJS to the
 * team's inbox (the service, template and public key are EmailJS's public
 * identifiers, meant to be in the page).
 *
 * Its labels are still the English they were before the site had two
 * languages; they belong in the contact page's catalogue (contactPage),
 * with the page built around this form.
 */

interface ContactForm {
    from_name: string;
    to_name: string;
    from_email: string;
    subject: string;
    message: string;
}

const EMPTY: ContactForm = {
    from_name: "",
    from_email: "",
    to_name: "Launchstack Support",
    subject: "",
    message: "",
};

function Field({
    label,
    name,
    value,
    onChange,
    type = "text",
}: {
    label: string;
    name: keyof ContactForm;
    value: string;
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
    type?: string;
}) {
    return (
        <div className="flex flex-col gap-1.5">
            <label
                className="text-ink-3 text-xs font-semibold uppercase tracking-[0.06em]"
                htmlFor={name}
            >
                {label}
            </label>
            <Input id={name} name={name} type={type} value={value} onChange={onChange} required />
        </div>
    );
}

export function ContactForm() {
    const [formData, setFormData] = useState<ContactForm>(EMPTY);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [submitStatus, setSubmitStatus] = useState<"idle" | "success" | "error">("idle");

    const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        setIsSubmitting(true);
        try {
            await emailjs.send(
                "service_q0kr5dd",
                "template_vaka75k",
                formData as unknown as Record<string, unknown>,
                { publicKey: "DSuoTHVw3sJe7tFVJ" }
            );
            setSubmitStatus("success");
            setFormData(EMPTY);
        } catch {
            setSubmitStatus("error");
        } finally {
            setIsSubmitting(false);
            setTimeout(() => setSubmitStatus("idle"), 5000);
        }
    };

    const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        const { name, value } = e.target;
        setFormData(prev => ({ ...prev, [name]: value }));
    };

    return (
        <form
            onSubmit={event => void handleSubmit(event)}
            className="border-line bg-panel flex max-w-xl flex-col gap-4 rounded-[var(--r-lg)] border p-7"
        >
            <h2 className="text-ink flex items-center gap-2.5 text-lg font-semibold">
                <MessageSquare aria-hidden="true" size={18} className="text-brand" />
                Contact us
            </h2>
            <Field
                label="Name"
                name="from_name"
                value={formData.from_name}
                onChange={handleChange}
            />
            <Field
                label="Email"
                name="from_email"
                type="email"
                value={formData.from_email}
                onChange={handleChange}
            />
            <Field
                label="Subject"
                name="subject"
                value={formData.subject}
                onChange={handleChange}
            />
            <div className="flex flex-col gap-1.5">
                <label
                    className="text-ink-3 text-xs font-semibold uppercase tracking-[0.06em]"
                    htmlFor="message"
                >
                    Message
                </label>
                <Textarea
                    id="message"
                    name="message"
                    value={formData.message}
                    onChange={handleChange}
                    rows={5}
                    required
                    className="min-h-[120px] resize-y"
                />
            </div>
            <Button type="submit" size="lg" disabled={isSubmitting} className="self-start">
                <Mail aria-hidden="true" />
                {isSubmitting ? "Sending…" : "Send message"}
            </Button>
            <p role="status" className="text-sm">
                {submitStatus === "success" ? (
                    <span className="text-success-ink">
                        Message sent successfully! We&rsquo;ll get back to you soon.
                    </span>
                ) : submitStatus === "error" ? (
                    <span className="text-danger-ink">
                        Oops! Something went wrong. Please try again.
                    </span>
                ) : null}
            </p>
        </form>
    );
}
