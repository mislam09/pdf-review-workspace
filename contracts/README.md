# HTTP contract samples

`v1/` holds one JSON sample for each request and response body in the API. Both test
suites read these files:

- the client parses each sample with the runtime schemas in `client/src/api/contract.ts`;
- the server deserializes each sample into its request/response records and checks that
  serializing the result produces the same JSON.

A field renamed or retyped on one side only makes one of the two suites fail.
