import type { APIRoute } from 'astro';
import { getStorefront } from '../../lib/api';
import { frontAnswer } from '../../lib/landing-domain';

/**
 * The front page of a domain that opens landing pages only
 * (lib/landing-domain.ts). Asked inside the worker the app wraps around the
 * build, for "/" and every website page on such a domain, with the visitor's
 * query. 404 everywhere else.
 */
export const prerender = false;

export const GET: APIRoute = ({ url }) => frontAnswer(url, getStorefront);
