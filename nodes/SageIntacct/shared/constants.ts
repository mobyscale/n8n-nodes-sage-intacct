export const REST_CREDENTIAL_TYPE = 'sageIntacctOAuth2Api';
export const XML_CREDENTIAL_TYPE = 'sageIntacctApi';

export const REST_BASE_URL = 'https://api.intacct.com/ia/api/v1';
export const DEFAULT_XML_ENDPOINT = 'https://api.intacct.com/ia/xml/xmlgw.phtml';

export const QUERY_PATH = '/services/core/query';

export const DEFAULT_MAX_CONCURRENT_REQUESTS = 2;

export const DISCOVERY_CACHE_TTL_MS = 10 * 60 * 1000;
export const DISCOVERY_CACHE_MAX_ENTRIES = 200;

/** Record pickers show live data, so their pages are kept for a shorter time than the models. */
export const RECORD_PICKER_CACHE_TTL_MS = 2 * 60 * 1000;
