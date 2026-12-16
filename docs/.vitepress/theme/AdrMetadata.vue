<!--
DrFed: A web-based platform for developing and debugging ActivityPub apps
Copyright (C) 2026 DrFed team

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program.  If not, see <https://www.gnu.org/licenses/>.
-->

<script setup lang="ts">
import { useData, withBase } from "vitepress";
import { computed, reactive } from "vue";

interface DecisionMaker {
  name: string;
  email?: string;
  website?: string;
  fediverse?: string;
  github?: string;
  gravatarHash?: string;
  fediverseProfile?: { url?: string; avatar?: string };
}

interface AdrFrontmatter {
  added?: string | Date;
  updated?: string | Date;
  "decision-makers"?: DecisionMaker[];
  "replaced-by"?: string;
  replaces?: string[];
  related?: string[];
}

const { frontmatter } = useData();
const metadata = computed(() => frontmatter.value as AdrFrontmatter);
const failedAvatars = reactive(new Set<string>());
const dateFormat = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeZone: "UTC",
});

const dates = computed(() =>
  [
    { label: "Added", value: metadata.value.added },
    { label: "Updated", value: metadata.value.updated },
  ].flatMap(({ label, value }) => {
    if (!value) return [];
    const iso =
      typeof value === "string"
        ? value.slice(0, 10)
        : value.toISOString().slice(0, 10);
    const timestamp = Date.parse(iso);
    if (Number.isNaN(timestamp)) return [];
    return [{ label, iso, text: dateFormat.format(timestamp) }];
  }),
);

function adrLinks(...paths: (string | undefined)[]) {
  return paths.flatMap((path) => {
    const filename = path?.replace(/^\.\//u, "");
    const match = /^(?<number>\d{4})-[a-z0-9-]+\.md$/u.exec(filename ?? "");
    if (!match?.groups) return [];
    return [
      {
        label: `ADR ${match.groups.number}`,
        href: withBase(`/adr/${match[0].slice(0, -3)}`),
      },
    ];
  });
}

const successor = computed(() => adrLinks(metadata.value["replaced-by"])[0]);
const relationships = computed(() =>
  [
    { label: "Replaces", links: adrLinks(...(metadata.value.replaces ?? [])) },
    { label: "Related", links: adrLinks(...(metadata.value.related ?? [])) },
  ].filter(({ links }) => links.length > 0),
);

function websiteLink(value?: string) {
  return value && /^https?:\/\//iu.test(value) ? value : undefined;
}

const people = computed(() =>
  (metadata.value["decision-makers"] ?? []).map((person) => {
    const github =
      person.github && /^[a-z0-9-]+$/iu.test(person.github)
        ? person.github
        : undefined;
    const githubProfile = github ? `https://github.com/${github}` : undefined;
    const gravatar = person.gravatarHash
      ? `https://gravatar.com/avatar/${person.gravatarHash}?s=96&d=404`
      : undefined;
    const website = websiteLink(person.website);
    const email = person.email?.trim();
    return {
      name: person.name,
      initials: person.name
        .trim()
        .split(/\s+/u)
        .slice(0, 2)
        .map((word) => Array.from(word)[0])
        .join("")
        .toUpperCase(),
      avatar: [
        person.fediverseProfile?.avatar,
        githubProfile ? `${githubProfile}.png?size=96` : undefined,
        gravatar,
      ].find((url) => url && !failedAvatars.has(url)),
      contacts: [
        {
          kind: "github",
          label: "GitHub",
          text: github ? `@${github}` : undefined,
          href: githubProfile,
        },
        {
          kind: "website",
          label: "Website",
          text: website?.replace(/^https?:\/\//iu, "").replace(/\/$/u, ""),
          href: website,
        },
        {
          kind: "fediverse",
          label: "Fediverse",
          text: person.fediverse?.replace(/^acct:/iu, "@"),
          href: person.fediverseProfile?.url,
        },
        {
          kind: "email",
          label: "Email",
          text: email,
          href: email ? `mailto:${email}` : undefined,
        },
      ].filter(({ text }) => text),
    };
  }),
);

function markAvatarUnavailable(image: HTMLImageElement) {
  const src = image.getAttribute("src");
  if (src) failedAvatars.add(src);
}

function checkAvatar(element: unknown) {
  // A statically rendered image can fail before Vue attaches its error handler.
  if (
    element instanceof HTMLImageElement &&
    element.complete &&
    element.naturalWidth === 0
  ) {
    markAvatarUnavailable(element);
  }
}
</script>

<template>
  <div class="adr-metadata">
    <p v-if="successor" class="adr-successor">
      Superseded by <a :href="successor.href">{{ successor.label }}</a>
    </p>

    <div class="adr-meta-heading">
      <dl v-if="dates.length" class="adr-dates">
        <div v-for="date in dates" :key="date.label">
          <dt>{{ date.label }}</dt>
          <dd>
            <time :datetime="date.iso">{{ date.text }}</time>
          </dd>
        </div>
      </dl>
      <a class="adr-index-link" :href="withBase('/adr/')">
        <span aria-hidden="true">←</span> All ADRs
      </a>
    </div>

    <div v-if="people.length" class="adr-people">
      <p id="adr-decision-makers" class="adr-label">Decision makers</p>
      <ul aria-labelledby="adr-decision-makers" class="adr-people-list">
        <li v-for="(person, index) in people" :key="index" class="adr-person">
          <span class="adr-avatar" aria-hidden="true">
            {{ person.initials }}
            <img
              v-if="person.avatar"
              :key="person.avatar"
              :ref="checkAvatar"
              :src="person.avatar"
              width="46"
              height="46"
              alt=""
              loading="lazy"
              referrerpolicy="no-referrer"
              @error="
                markAvatarUnavailable($event.currentTarget as HTMLImageElement)
              "
            />
          </span>
          <div class="adr-person-details">
            <div class="adr-person-name">{{ person.name }}</div>
            <ul v-if="person.contacts.length" class="adr-contacts">
              <li v-for="contact in person.contacts" :key="contact.kind">
                <component
                  :is="contact.href ? 'a' : 'span'"
                  class="adr-contact"
                  :href="contact.href"
                  :aria-label="
                    contact.href
                      ? `${contact.label} ${contact.text}`
                      : undefined
                  "
                >
                  <svg
                    class="adr-contact-icon"
                    width="14"
                    height="14"
                    aria-hidden="true"
                  >
                    <use
                      :href="withBase(`/adr-contact-icons.svg#${contact.kind}`)"
                    />
                  </svg>
                  <span
                    class="adr-contact-text"
                    :class="{ 'adr-handle': contact.kind === 'fediverse' }"
                    >{{ contact.text }}</span
                  >
                </component>
              </li>
            </ul>
          </div>
        </li>
      </ul>
    </div>

    <dl v-if="relationships.length" class="adr-relationships">
      <div v-for="relationship in relationships" :key="relationship.label">
        <dt>{{ relationship.label }}</dt>
        <dd>
          <a
            v-for="link in relationship.links"
            :key="link.href"
            :href="link.href"
            >{{ link.label }}</a
          >
        </dd>
      </div>
    </dl>
  </div>
</template>

<style scoped>
.adr-metadata {
  margin-block: 20px 24px;
  border-top: 1px solid var(--vp-c-divider);
  font-size: 13px;
  line-height: 1.5;
}

.adr-metadata :is(p, ul, li, dl, dd) {
  margin: 0;
  padding: 0;
  line-height: inherit;
}

.adr-metadata ul {
  list-style: none;
}

.adr-metadata :is(dt, .adr-label) {
  color: var(--vp-c-text-2);
  font-size: 12px;
  font-weight: 600;
}

.adr-meta-heading,
.adr-dates,
.adr-relationships,
.adr-relationships dd {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 24px;
}

.adr-meta-heading {
  min-height: 52px;
  justify-content: space-between;
  padding-block: 6px;
}

.adr-dates > div,
.adr-relationships > div {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.adr-dates time {
  font-variant-numeric: tabular-nums;
}

.adr-index-link {
  margin-inline-start: auto;
}

.adr-people,
.adr-relationships {
  padding-block: 14px;
  border-top: 1px solid var(--vp-c-divider);
}

.adr-people .adr-people-list {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 248px), 1fr));
  gap: 8px;
  margin-top: 8px;
}

.adr-people-list .adr-person {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  min-width: 0;
  padding: 11px 12px;
  border-radius: 8px;
  background: var(--vp-c-bg-soft);
}

.adr-avatar {
  position: relative;
  display: grid;
  flex: 0 0 46px;
  height: 46px;
  margin-top: 2px;
  place-items: center;
  overflow: hidden;
  border-radius: 50%;
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
  font-family: var(--drfed-font-serif);
  font-size: 16px;
}

.adr-avatar img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.adr-person-details {
  min-width: 0;
}

.adr-person-name {
  color: var(--vp-c-text-1);
  font-size: 15px;
  font-weight: 620;
  overflow-wrap: anywhere;
}

.adr-person-details .adr-contacts {
  display: flex;
  flex-wrap: wrap;
  column-gap: 14px;
}

.adr-contacts li {
  min-width: 0;
}

.adr-contacts .adr-contact {
  display: flex;
  align-items: baseline;
  gap: 5px;
  padding-block: 4px;
  color: var(--vp-c-text-2);
  font-size: 12px;
}

.adr-contact-icon {
  flex: none;
  translate: 0 2px;
  color: currentColor;
}

.adr-contact-text {
  overflow-wrap: anywhere;
}

.adr-handle {
  -webkit-user-select: all;
  user-select: all;
}

.adr-contacts a.adr-contact {
  text-decoration: none;
}

.adr-contacts a .adr-contact-text {
  text-decoration: underline;
  text-decoration-color: var(--vp-c-border);
  text-underline-offset: 3px;
}

.adr-contacts a.adr-contact:hover,
.adr-contacts a.adr-contact:focus-visible {
  color: var(--vp-c-brand-1);
}

.adr-contacts a:is(:hover, :focus-visible) .adr-contact-text {
  text-decoration-color: currentColor;
}

.adr-metadata a:focus-visible {
  outline: 2px solid var(--vp-c-brand-1);
  outline-offset: 2px;
}

.adr-metadata .adr-successor {
  padding: 10px 12px;
  border-inline-start: 3px solid var(--vp-c-brand-1);
  background: var(--vp-c-brand-soft);
  font-weight: 600;
}
</style>
