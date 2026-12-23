/** Số chiều embedding của model nhận diện trên app (SFace IR50 e256, NCNN). */
const EMBEDDING_DIM = 256;

/**
 * Tên model tạo ra embedding, phải khớp kFaceModel trong app.
 * Vector của hai model khác nhau không so được dù cùng số chiều.
 */
const EMBEDDING_MODEL = 'sface_ir50_e256_b160000';

module.exports = { EMBEDDING_DIM, EMBEDDING_MODEL };
